// The effort pickers offer the levels of the chosen model only
// (`MODEL_EFFORTS` in packages/shared), and picking a model selects its
// recommended level.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  MODEL_PRESETS,
  REASONING_EFFORTS,
  type ReasoningEffort,
} from "@hibana/shared/catalog";
import {
  applyUserOverridePatch,
  emptyUserOverride,
  type UserOverrideRow,
} from "@hibana/shared/settings";

const presets = MODEL_PRESETS.map((p) => ({ ...p, published: true }));

async function mockApi(page: Page, start: Partial<UserOverrideRow> = {}) {
  let row: UserOverrideRow = { ...emptyUserOverride(), ...start };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = {
      "/api/me": {
        id: "1",
        username: "xuanling",
        avatar: null,
        role: "administrator",
        can_manage_users: true,
      },
      "/api/guilds": { guilds: [] },
      "/api/catalog": {
        presets,
        efforts: REASONING_EFFORTS,
        exa: ["auto", "off"],
        roles: ["administrator", "moderator", "premium", "standard", "free"],
        triggers: ["hibana"],
      },
    }[path];
    if (json) return route.fulfill({ json });
    if (path !== "/api/me/settings")
      throw new Error(`Unexpected API request: ${path}`);
    if (route.request().method() === "PATCH")
      row = applyUserOverridePatch(row, route.request().postDataJSON());
    return route.fulfill({ json: { settings: row } });
  });
}

const effort = (page: Page) =>
  page.getByRole("combobox", { name: "effort", exact: true });
/** The levels a picker lists; it is closed again afterwards. */
async function levels(page: Page, picker: Locator) {
  await picker.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  const names = await page.getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toBeHidden();
  return names
    .map((name) => name.trim())
    .filter((name) => (REASONING_EFFORTS as readonly string[]).includes(name));
}

for (const [id, offered, recommended] of [
  ["ds-deepseek-flash", ["none", "low", "high", "max"], "high"],
  ["gemini-4-carbon", ["low", "medium", "high"], "medium"],
  ["gemini-4-neon", ["low", "medium", "high", "xhigh"], "medium"],
] as [string, ReasoningEffort[], ReasoningEffort][])
  test(`picking ${id} offers its own effort levels`, async ({ page }) => {
    await mockApi(page);
    await page.goto("/me");
    // No model of the user's own yet: any level may apply.
    await expect(effort(page)).toContainText("デフォルト");
    expect(await levels(page, effort(page))).toEqual([...REASONING_EFFORTS]);

    const preset = presets.find((p) => p.id === id)!;
    await page.getByRole("button", { name: "モデルを変更" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("searchbox").fill(preset.model);
    await dialog.locator(".picker-row", { hasText: preset.model }).click();
    await expect(effort(page)).toHaveText(recommended);
    expect(await levels(page, effort(page))).toEqual(offered);
    await page.screenshot({
      path: `test-results/model-efforts-${id}.png`,
      animations: "disabled",
    });
  });

test("a stored level the model lacks is shown as the one it runs as", async ({
  page,
}) => {
  await mockApi(page, {
    selection: { provider: "deepseek", model: "deepseek-flash" },
    effort: "medium",
    subagent_model: { mode: "fixed", preset: "gemini-3.7-flash" },
    subagent_effort: { mode: "fixed", effort: "max" },
  });
  await page.goto("/me");
  await expect(effort(page)).toHaveText("high");
  const child = page.getByRole("combobox", {
    name: "サブエージェントの固定 effort",
  });
  await expect(child).toHaveText("high");
  expect(await levels(page, child)).toEqual(["low", "medium", "high"]);
});
