import { expect, test } from "@playwright/test";

const HEADERS = { "x-dev-user-email": "tasks@test" };
const run = String(Date.now());

function isoToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

test.describe("Tasks & Calendar workspace + mobile keyboard scrolling", () => {
  test("creates, views in Agenda/Day/Week, completes recurring task, and jumps to linked note", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      extraHTTPHeaders: HEADERS,
    });
    const page = await ctx.newPage();

    // Seed a note to link a task to
    const noteRes = await ctx.request.post("/api/notes", {
      data: { content: `# Project Brief ${run}\n\nLinked context.` },
    });
    expect(noteRes.ok()).toBe(true);
    const note = (await noteRes.json()) as { id: string };

    await page.goto("/");
    // Top-level switch to Tasks
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await expect(page).toHaveURL(/\/tasks\/agenda$/);

    // Quick-add a task in Agenda
    const quickTitle = `Buy coffee ${run}`;
    await page.getByLabel("Quick add task").fill(quickTitle);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText(quickTitle)).toBeVisible();

    // Create a time-blocked recurring task linked to our note via the modal
    await page.getByRole("button", { name: "New task" }).click();
    const modal = page.getByRole("dialog", { name: "New task" });
    const timedTitle = `Deep work ${run}`;
    await modal.getByLabel("Task title").fill(timedTitle);
    await modal.getByLabel("Due date").fill(isoToday());
    await modal.getByLabel("Due time").fill("11:00");
    await modal.getByLabel("Recurrence").selectOption("daily");
    await modal.getByLabel("Linked note").selectOption(note.id);
    await modal.getByRole("button", { name: "Create task" }).click();
    await expect(modal).toBeHidden();

    // Verify in Day view on the time grid
    await page.getByRole("tab", { name: "Day" }).click();
    await expect(page).toHaveURL(/\/tasks\/day$/);
    await expect(page.getByText(timedTitle)).toBeVisible();

    // Verify in Week view
    await page.getByRole("tab", { name: "Week" }).click();
    await expect(page).toHaveURL(/\/tasks\/week$/);
    await expect(page.getByText(timedTitle)).toBeVisible();

    // Return to Agenda, jump to linked note, then complete recurring task
    await page.getByRole("tab", { name: "Agenda" }).click();
    await page
      .getByRole("button", { name: `Open linked note Project Brief ${run}` })
      .click();
    await expect(page.locator('[aria-label="Note content"]')).toContainText(
      `Project Brief ${run}`,
    );

    // Go back to Tasks and complete the recurring task -> spawns tomorrow's occurrence
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: `Complete ${timedTitle}` }).click();
    await expect(page.getByText("Tomorrow (1)")).toBeVisible();

    // Clean up test records
    const allTasks = (await (await ctx.request.get("/api/tasks")).json()) as {
      id: string;
      title: string;
    }[];
    for (const t of allTasks) {
      if (t.title.includes(run)) {
        await ctx.request.delete(`/api/tasks/${t.id}`);
      }
    }
    await ctx.request.delete(`/api/notes/${note.id}`);
    await ctx.close();
  });

  test("keeps the selected line visible when mobile viewport shrinks for virtual keyboard", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      extraHTTPHeaders: HEADERS,
    });
    const page = await ctx.newPage();

    const lines = Array.from(
      { length: 40 },
      (_, idx) => `Paragraph ${idx + 1}: mobile keyboard scroll test ${run}.`,
    ).join("\n\n");
    const noteRes = await ctx.request.post("/api/notes", {
      data: { content: `# Long Mobile Note ${run}\n\n${lines}` },
    });
    const note = (await noteRes.json()) as { id: string };

    await page.goto(`/notes/${note.id}`);
    const editor = page.locator('[aria-label="Note content"]');
    await expect(editor).toBeVisible();

    // Scroll to a line near the bottom of the 844px viewport and click it
    const target = editor.locator("p", { hasText: "Paragraph 36:" });
    await target.scrollIntoViewIfNeeded();
    await target.click();
    await page.waitForTimeout(150);

    // Shrink viewport to simulate virtual keyboard opening (844px -> 460px)
    await page.setViewportSize({ width: 390, height: 460 });
    await page.waitForTimeout(350);

    const visibility = await page.evaluate(() => {
      const sel = window.getSelection();
      const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      const rect = range ? range.getBoundingClientRect() : null;
      const scroller = document
        .querySelector(".tiptap")
        ?.closest(".overflow-y-auto");
      const sRect = scroller?.getBoundingClientRect();
      return {
        caretTop: rect?.top ?? -1,
        caretBottom: rect?.bottom ?? -1,
        scrollerTop: sRect?.top ?? -1,
        scrollerBottom: sRect?.bottom ?? -1,
      };
    });

    expect(visibility.caretTop).toBeGreaterThanOrEqual(visibility.scrollerTop);
    expect(visibility.caretBottom).toBeLessThanOrEqual(
      visibility.scrollerBottom,
    );

    await ctx.request.delete(`/api/notes/${note.id}`);
    await ctx.close();
  });
});
