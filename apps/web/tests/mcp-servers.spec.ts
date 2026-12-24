// External MCP servers registered on 全体の設定 (docs/mcp.md): who sees what,
// and that a key goes to the API once and is never shown.
import { expect, test, type Page } from "@playwright/test";
import { emptyAppSettings } from "@hibana/shared/settings";
import type { McpServerView } from "@hibana/shared/mcp";

const GUILDS = [
  { id: "100000000000000001", name: "Alpha Guild", icon: null, preset: null },
  { id: "100000000000000002", name: "Beta Guild", icon: null, preset: null },
];
const TOKEN = "fixture-bearer-value-123456";
const notes: McpServerView = {
  name: "notes",
  description: "メモを検索します",
  url: "https://mcp.example.com/mcp",
  enabled: true,
  guild_ids: [GUILDS[0]!.id],
  token: "stored",
};

type Write = { method: string; path: string; body: Record<string, unknown> };
async function mockApi(
  page: Page,
  {
    servers = [] as McpServerView[],
    canEdit = true,
    tokenProblem = null as string | null,
  } = {},
) {
  const writes: Write[] = [];
  let version = 1;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, json: body });
    if (path === "/api/me")
      return json({
        id: "1",
        username: "xuanling",
        avatar: null,
        role: canEdit ? "moderator" : "free",
        can_manage_users: canEdit,
        can_manage_app_settings: canEdit,
      });
    if (path === "/api/guilds") return json({ guilds: GUILDS });
    if (path === "/api/catalog")
      return json({ presets: [], efforts: [], exa: [], roles: [] });
    if (path === "/api/app-settings")
      return json({
        settings: emptyAppSettings(),
        defaults: emptyAppSettings(),
        can_edit: canEdit,
      });
    if (path === "/api/budget-fallback")
      return json({
        fallback: { preset: "x", effort: "high" },
        threshold_usd: 10,
        presets: [],
        efforts: ["high"],
        can_edit: canEdit,
        status: { configured: false },
      });
    if (path === "/api/sync-status")
      return json({
        snapshot_version: version,
        applied_version: version,
        applied_at: 1,
      });
    if (!path.startsWith("/api/mcp-servers"))
      throw new Error(`Unexpected API request: ${path}`);
    if (method === "GET")
      return json(
        canEdit
          ? { servers, can_edit: true, token_problem: tokenProblem }
          : {
              servers: servers.map(({ name, description }) => ({
                name,
                description,
              })),
              can_edit: false,
            },
      );
    const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
    writes.push({ method, path, body });
    const { token, ...fields } = body;
    const name = path.split("/")[3];
    const key = (old: McpServerView["token"]) =>
      token === undefined ? old : token === null ? "none" : "stored";
    if (method === "POST") {
      if (servers.some((s) => s.name === body.name))
        return json({ error: "同じ名前の MCP サーバーがあります" }, 409);
      servers = [
        ...servers,
        { ...(fields as McpServerView), token: key("none") },
      ];
    } else if (method === "PATCH")
      servers = servers.map((s) =>
        s.name === name ? { ...s, ...fields, token: key(s.token) } : s,
      );
    else servers = servers.filter((s) => s.name !== name);
    return json({ servers, snapshot_version: ++version });
  });
  return writes;
}
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

for (const width of [1440, 390]) {
  test(`a Moderator registers, edits and deletes an MCP server: ${width}px`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const writes = await mockApi(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings");
    const section = page.locator("#mcp-servers");
    await expect(section).toContainText("登録した MCP サーバーはありません。");

    await section.getByRole("button", { name: "MCP サーバーを登録" }).click();
    const dialog = page.getByRole("dialog", { name: "MCP サーバーを登録" });
    await dialog.getByRole("textbox", { name: "名前" }).fill("notes");
    await dialog
      .getByRole("textbox", { name: "説明" })
      .fill("メモを検索します");
    await dialog
      .getByRole("textbox", { name: "URL" })
      .fill("https://mcp.example.com/mcp");
    const key = dialog.getByLabel("合鍵", { exact: true });
    await expect(key).toHaveAttribute("type", "password");
    await key.fill(TOKEN);
    await dialog.getByRole("checkbox", { name: "Alpha Guild" }).check();
    expect(await fits(page)).toBe(true);
    await page.screenshot({
      path: `test-results/mcp-register-${width}.png`,
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "登録", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/api/mcp-servers",
        body: {
          name: "notes",
          description: "メモを検索します",
          url: "https://mcp.example.com/mcp",
          enabled: true,
          guild_ids: [GUILDS[0]!.id],
          token: TOKEN,
        },
      },
    ]);
    const row = section.getByRole("listitem", { name: "notes" });
    await expect(row).toContainText("有効");
    await expect(row).toContainText("合鍵あり");
    await expect(row).toContainText("使えるサーバー: Alpha Guild");
    expect(await page.content()).not.toContain(TOKEN);
    expect(await fits(page)).toBe(true);
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `test-results/mcp-servers-${width}.png`,
      animations: "disabled",
    });

    // Editing leaves the key alone unless it is replaced or removed.
    await row.getByRole("button", { name: "編集" }).click();
    const editor = page.getByRole("dialog", { name: "notes を編集" });
    await expect(editor.getByRole("textbox", { name: "名前" })).toHaveCount(0);
    await expect(editor.getByLabel("合鍵", { exact: true })).toHaveCount(0);
    await editor.getByRole("checkbox", { name: "Beta Guild" }).check();
    await editor
      .getByRole("group", { name: "有効" })
      .getByRole("button", { name: "OFF", exact: true })
      .click();
    await editor.getByRole("button", { name: "保存" }).click();
    await expect(row).toContainText("無効");
    await expect(row).toContainText("Alpha Guild、Beta Guild");
    expect(writes[1]).toEqual({
      method: "PATCH",
      path: "/api/mcp-servers/notes",
      body: {
        description: "メモを検索します",
        url: "https://mcp.example.com/mcp",
        enabled: false,
        guild_ids: GUILDS.map((g) => g.id),
      },
    });
    await row.getByRole("button", { name: "編集" }).click();
    await editor.getByRole("button", { name: "入れ替える" }).click();
    await expect(editor.getByLabel("合鍵", { exact: true })).toHaveValue("");
    await editor.getByRole("button", { name: "削除する" }).click();
    await editor.getByRole("button", { name: "保存" }).click();
    await expect(row).toContainText("合鍵なし");
    expect(writes[2]!.body.token).toBeNull();

    await row.getByRole("button", { name: "削除" }).click();
    const confirm = page.getByRole("dialog", { name: "MCP サーバーを削除" });
    await expect(confirm).toContainText("notes");
    await confirm.getByRole("button", { name: "削除", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(section).toContainText("登録した MCP サーバーはありません。");
    expect(writes[3]).toMatchObject({
      method: "DELETE",
      path: "/api/mcp-servers/notes",
    });
    expect(errors).toEqual([]);
  });
}

test("a refusal stays in the dialog, and a missing session secret only closes the key field", async ({
  page,
}) => {
  const problem =
    "設定 API に環境変数 WEB_SESSION_SECRET が無いため、合鍵を保存できません";
  await mockApi(page, {
    servers: [{ ...notes, token: "unreadable", guild_ids: [] }],
    tokenProblem: problem,
  });
  await page.goto("/settings");
  const section = page.locator("#mcp-servers");
  const row = section.getByRole("listitem", { name: "notes" });
  await expect(row).toContainText("合鍵を読み出せません");
  await expect(row).toContainText("どこでも使えません");

  await section.getByRole("button", { name: "MCP サーバーを登録" }).click();
  const dialog = page.getByRole("dialog", { name: "MCP サーバーを登録" });
  await expect(dialog).toContainText(problem);
  await expect(dialog.getByLabel("合鍵", { exact: true })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "名前" }).fill("notes");
  await dialog
    .getByRole("textbox", { name: "URL" })
    .fill("https://mcp.example.com/mcp");
  await dialog.getByRole("button", { name: "登録", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "同じ名前の MCP サーバーがあります",
  );
  await expect(dialog.getByRole("textbox", { name: "名前" })).toHaveValue(
    "notes",
  );
});

test("a member below Moderator sees names and descriptions only", async ({
  page,
}) => {
  const writes = await mockApi(page, { servers: [notes], canEdit: false });
  await page.goto("/settings");
  const section = page.locator("#mcp-servers");
  await expect(section.getByRole("listitem")).toHaveText(
    "notesメモを検索します",
  );
  await expect(section.getByRole("button")).toHaveCount(0);
  await expect(section).not.toContainText("合鍵");
  expect(writes).toEqual([]);
});
