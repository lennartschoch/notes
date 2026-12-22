import { expect, test, type Page } from "@playwright/test";

const ALICE = { "x-dev-user-email": "alice@test" };
const BOB = { "x-dev-user-email": "bob@test" };

const NOTE_TITLE = "Live sync note";

function editor(page: Page) {
  return page.locator('[aria-label="Note content"]');
}

function noteItem(page: Page, title: string) {
  return page.locator("li").filter({ hasText: title });
}

function noteButton(page: Page, title: string) {
  return noteItem(page, title).getByRole("button").first();
}

async function appendToNote(page: Page, text: string) {
  const content = editor(page);
  await content.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(text);
}

test("live sync merges concurrent edits, preserves per-user undo, and pushes deletions without polling", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const aliceContext = await browser.newContext({ extraHTTPHeaders: ALICE });
  const bobContext = await browser.newContext({ extraHTTPHeaders: BOB });
  const alicePage = await aliceContext.newPage();
  const bobPage = await bobContext.newPage();

  try {
    await test.step("shares a note and both users open it", async () => {
      await alicePage.goto("/");
      await alicePage.getByRole("button", { name: "New" }).click();
      await appendToNote(alicePage, NOTE_TITLE);
      await expect(alicePage.locator('[aria-live="polite"]')).toHaveText(
        "Saved",
      );
      await alicePage
        .getByRole("button", { name: "Private", exact: true })
        .click();

      await bobPage.goto("/");
      await noteButton(bobPage, NOTE_TITLE).click();
      await expect(editor(bobPage)).toContainText(NOTE_TITLE);
    });

    await test.step("shows each user a presence chip for the other", async () => {
      await expect(
        alicePage.locator('[title*="bob@test"]').first(),
      ).toBeVisible();
      await expect(
        bobPage.locator('[title*="alice@test"]').first(),
      ).toBeVisible();
    });

    await test.step("marks a typing peer as editing", async () => {
      await appendToNote(alicePage, " typing by alice");
      await expect(bobPage.locator('[title*="is editing"]')).toBeVisible();
    });

    await test.step("pushes an edit to the other user without a poll", async () => {
      // The periodic refresh runs every 15s; a live CRDT push must land well
      // inside this timeout even if neither page is woken or reloaded.
      await appendToNote(alicePage, " hello from alice");
      await expect(editor(bobPage)).toContainText("hello from alice", {
        timeout: 4_000,
      });
    });

    await test.step("merges simultaneous edits on the same line without losing either user's work", async () => {
      // Wait past Y.UndoManager's 500ms capture window so the upcoming edit
      // forms its own undo group distinct from creating the note title.
      await alicePage.waitForTimeout(600);

      // Position Alice at the start and Bob at the end of the exact same line,
      // then type concurrently. Yjs merges both edits without any conflict.
      await editor(alicePage).click();
      await alicePage.keyboard.press("Control+Home");
      await editor(bobPage).click();
      await bobPage.keyboard.press("Control+End");

      await Promise.all([
        alicePage.keyboard.insertText("alice-prefix "),
        bobPage.keyboard.insertText(" bob-suffix"),
      ]);

      await expect(editor(alicePage)).toContainText("alice-prefix", {
        timeout: 5_000,
      });
      await expect(editor(alicePage)).toContainText("bob-suffix", {
        timeout: 5_000,
      });
      await expect(editor(bobPage)).toContainText("alice-prefix", {
        timeout: 5_000,
      });
      await expect(editor(bobPage)).toContainText("bob-suffix", {
        timeout: 5_000,
      });
      await expect(alicePage.locator('[aria-live="polite"]')).toHaveText(
        "Saved",
      );
      await expect(bobPage.locator('[aria-live="polite"]')).toHaveText("Saved");
    });

    await test.step("per-user undo reverts only the local user's edit and keeps the peer's edit", async () => {
      await editor(alicePage).click();
      await alicePage
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(editor(alicePage)).not.toContainText("alice-prefix", {
        timeout: 5_000,
      });
      await expect(editor(alicePage)).toContainText(NOTE_TITLE);
      await expect(editor(alicePage)).toContainText("bob-suffix");
      await expect(editor(bobPage)).not.toContainText("alice-prefix", {
        timeout: 5_000,
      });
      await expect(editor(bobPage)).toContainText(NOTE_TITLE);
      await expect(editor(bobPage)).toContainText("bob-suffix");
    });

    await test.step("pushes a deletion to the other user without a poll", async () => {
      alicePage.once("dialog", (dialog) => void dialog.accept());
      await noteItem(alicePage, NOTE_TITLE)
        .getByRole("button", { name: "Delete note" })
        .click();
      await expect(noteItem(alicePage, NOTE_TITLE)).toHaveCount(0);
      await expect(noteItem(bobPage, NOTE_TITLE)).toHaveCount(0, {
        timeout: 4_000,
      });
    });
  } finally {
    await aliceContext.close();
    await bobContext.close();
  }
});
