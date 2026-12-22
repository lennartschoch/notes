import { expect, test, type Page } from "@playwright/test";

const ALICE = { "x-dev-user-email": "alice@test" };
const BOB = { "x-dev-user-email": "bob@test" };

const PRIVATE_NOTE = "Alice private alpha";
const PUBLIC_NOTE = "Alice public bravo";
const REVOKED_NOTE = "Alice revocable charlie";
const RAPID_NOTE = "Alice rapid note";
const ALICE_EDIT = "plus alice edit";
const BOB_EDIT = "plus bob edit";

interface Note {
  id: string;
  content: string;
  version: number;
  visibility: "private" | "public";
}

function status(page: Page) {
  return page.locator('[aria-live="polite"]');
}

function editor(page: Page) {
  return page.locator('[aria-label="Note content"]');
}

function noteItem(page: Page, title: string) {
  return page.locator("li").filter({ hasText: title });
}

function noteButton(page: Page, title: string) {
  return noteItem(page, title).getByRole("button").first();
}

async function wake(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function appendToNote(page: Page, text: string) {
  const content = editor(page);
  await content.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(text);
}

test("multiplayer note lifecycle", async ({ browser, playwright, baseURL }) => {
  test.setTimeout(120_000);
  const aliceContext = await browser.newContext({ extraHTTPHeaders: ALICE });
  const deviceTwoContext = await browser.newContext({
    extraHTTPHeaders: ALICE,
  });
  const bobContext = await browser.newContext({ extraHTTPHeaders: BOB });
  const alicePage = await aliceContext.newPage();
  const deviceTwoPage = await deviceTwoContext.newPage();
  const bobPage = await bobContext.newPage();
  const aliceApi = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: ALICE,
  });

  let publicNoteId = "";

  try {
    await test.step("creates a private note that persists across reloads", async () => {
      await alicePage.goto("/");
      await expect(alicePage.getByText("No notes yet")).toBeVisible();
      await bobPage.goto("/");
      await expect(bobPage.getByText("No notes yet")).toBeVisible();

      await alicePage.getByRole("button", { name: "New" }).click();
      await expect(editor(alicePage)).toBeVisible();
      await appendToNote(alicePage, PRIVATE_NOTE);
      await expect(status(alicePage)).toHaveText("Saved");

      await alicePage.reload();
      await expect(noteButton(alicePage, PRIVATE_NOTE)).toBeVisible();
      await expect(editor(alicePage)).toContainText(PRIVATE_NOTE);
    });

    await test.step("keeps a private note hidden from another user", async () => {
      await wake(bobPage);
      await expect(noteItem(bobPage, PRIVATE_NOTE)).toHaveCount(0);
      await expect(bobPage.getByText("No notes yet")).toBeVisible();
    });

    await test.step("shares a public note with the other user", async () => {
      await alicePage.getByRole("button", { name: "New" }).click();
      await appendToNote(alicePage, PUBLIC_NOTE);
      await expect(status(alicePage)).toHaveText("Saved");

      await alicePage
        .getByRole("button", { name: "Private", exact: true })
        .click();
      await expect(
        alicePage.getByRole("button", { name: "Public", exact: true }),
      ).toBeVisible();

      await expect(noteButton(bobPage, PUBLIC_NOTE)).toBeVisible();
      await expect(noteItem(bobPage, PRIVATE_NOTE)).toHaveCount(0);
    });

    await test.step("propagates one user's edit to another user's open view", async () => {
      await noteButton(bobPage, PUBLIC_NOTE).click();
      await expect(editor(bobPage)).toContainText(PUBLIC_NOTE);

      await noteButton(alicePage, PUBLIC_NOTE).click();
      await appendToNote(alicePage, ` ${ALICE_EDIT}`);
      await expect(status(alicePage)).toHaveText("Saved");

      await expect(editor(bobPage)).toContainText(ALICE_EDIT);
    });

    await test.step("persists an edit made by a non-owner of a public note", async () => {
      await expect(editor(bobPage)).toBeVisible();
      await appendToNote(bobPage, ` ${BOB_EDIT}`);
      await expect(status(bobPage)).toHaveText("Saved");
      await expect(editor(bobPage)).toContainText(BOB_EDIT);

      // A non-owner may edit a public note's content but must not be able to
      // change sharing, so the visibility control stays disabled.
      await expect(
        bobPage.getByRole("button", { name: "Public", exact: true }),
      ).toBeDisabled();

      // The edit must survive a reload in SQLite.
      await bobPage.reload();
      await noteButton(bobPage, PUBLIC_NOTE).click();
      await expect(editor(bobPage)).toContainText(BOB_EDIT);
      await expect(editor(bobPage)).toContainText(ALICE_EDIT);
    });

    await test.step("merges an offline edit with a concurrent online edit on reconnect without data loss", async () => {
      await deviceTwoPage.goto("/");
      await noteButton(deviceTwoPage, PUBLIC_NOTE).click();
      await expect(editor(deviceTwoPage)).toContainText(BOB_EDIT);

      const list = (await (await aliceApi.get("/api/notes")).json()) as Note[];
      const note = list.find((candidate) =>
        candidate.content.includes(PUBLIC_NOTE),
      );
      if (!note) throw new Error("public note not found via API");
      publicNoteId = note.id;

      // Take device two offline while Alice keeps editing the exact same note
      // online. Both edits touch the same paragraph; Yjs must merge them cleanly.
      await deviceTwoContext.setOffline(true);
      await expect(
        deviceTwoPage.locator('[data-live-status="offline"]'),
      ).toBeVisible({ timeout: 10_000 });

      await editor(deviceTwoPage).click();
      await deviceTwoPage.keyboard.press("Control+End");
      await deviceTwoPage.keyboard.insertText(" offline-device-two");
      await expect(status(deviceTwoPage)).toHaveText("Saved on device");

      await editor(alicePage).click();
      await alicePage.keyboard.press("Control+Home");
      await alicePage.keyboard.insertText("online-alice ");
      await expect(status(alicePage)).toHaveText("Saved");

      // Reconnect device two -> offline CRDT ops merge with Alice's online edit.
      await deviceTwoContext.setOffline(false);
      await deviceTwoPage.evaluate(() =>
        window.dispatchEvent(new Event("online")),
      );

      await expect(status(deviceTwoPage)).toHaveText("Saved", {
        timeout: 10_000,
      });
      await expect(editor(deviceTwoPage)).toContainText("online-alice");
      await expect(editor(deviceTwoPage)).toContainText("offline-device-two");
      await expect(editor(alicePage)).toContainText("online-alice");
      await expect(editor(alicePage)).toContainText("offline-device-two");
    });

    await test.step("propagates deletion to the other user", async () => {
      const publicItem = (page: Page) =>
        page.locator(`li[data-note-id="${publicNoteId}"]`);
      alicePage.once("dialog", (dialog) => void dialog.accept());
      await publicItem(alicePage)
        .getByRole("button", { name: "Delete note" })
        .click();
      await expect(publicItem(alicePage)).toHaveCount(0);
      await expect(publicItem(bobPage)).toHaveCount(0, { timeout: 5_000 });
    });

    await test.step("evicts a collaborator immediately on visibility revocation and rejects late offline edits", async () => {
      await alicePage.getByRole("button", { name: "New" }).click();
      await appendToNote(alicePage, REVOKED_NOTE);
      await expect(status(alicePage)).toHaveText("Saved");
      await alicePage
        .getByRole("button", { name: "Private", exact: true })
        .click();

      await expect(noteButton(bobPage, REVOKED_NOTE)).toBeVisible();
      await noteButton(bobPage, REVOKED_NOTE).click();
      await expect(editor(bobPage)).toContainText(REVOKED_NOTE);

      // Bob goes offline and makes an edit while Alice revokes public access.
      await bobContext.setOffline(true);
      await expect(bobPage.locator('[data-live-status="offline"]')).toBeVisible(
        { timeout: 10_000 },
      );
      await appendToNote(bobPage, " unauthorized-bob-edit");
      await expect(status(bobPage)).toHaveText("Saved on device");

      await alicePage
        .getByRole("button", { name: "Public", exact: true })
        .click();
      await expect(
        alicePage.getByRole("button", { name: "Private", exact: true }),
      ).toBeVisible();

      // When Bob reconnects, his offline update must be refused and the note
      // must vanish from his UI without modifying Alice's private copy.
      await bobContext.setOffline(false);
      await bobPage.evaluate(() => window.dispatchEvent(new Event("online")));

      await expect(noteItem(bobPage, REVOKED_NOTE)).toHaveCount(0, {
        timeout: 10_000,
      });
      await expect(editor(alicePage)).toContainText(REVOKED_NOTE);
      await expect(editor(alicePage)).not.toContainText(
        "unauthorized-bob-edit",
      );

      // Clean up.
      alicePage.once("dialog", (dialog) => void dialog.accept());
      await noteItem(alicePage, REVOKED_NOTE)
        .getByRole("button", { name: "Delete note" })
        .click();
      await expect(noteItem(alicePage, REVOKED_NOTE)).toHaveCount(0);
    });

    await test.step("streams rapid continuous edits cleanly without self-conflicts", async () => {
      await alicePage.getByRole("button", { name: "New" }).click();
      await appendToNote(alicePage, RAPID_NOTE);
      await expect(status(alicePage)).toHaveText("Saved");

      await appendToNote(alicePage, " one");
      await appendToNote(alicePage, " two");
      await appendToNote(alicePage, " three");

      await expect(status(alicePage)).toHaveText("Saved");
      await expect(editor(alicePage)).toContainText("one two three");
    });
  } finally {
    await aliceApi.dispose();
    await aliceContext.close();
    await deviceTwoContext.close();
    await bobContext.close();
  }
});
