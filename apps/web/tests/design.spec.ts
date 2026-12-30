import { expect, test, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import {
  emptyAppSettings,
  emptyGuild,
  emptyUserOverride,
  normalizeContext,
  subagentModePatch,
} from "@hibana/shared/settings";
import { AUTO_ROUTE_FALLBACK, modelName } from "@hibana/shared/catalog";
import {
  APP_SETTINGS,
  GUILD_PAGES,
  GUILD_SETTINGS,
  guildPath,
} from "../src/nav";

const guilds = [
  { id: "100", name: "Design workspace", icon: null, preset: "DeepSeek V4" },
  { id: "200", name: "開発コミュニティ", icon: null, preset: "Claude Opus" },
  { id: "300", name: "Research lab", icon: null, preset: "GPT" },
];
// 定時アクション: one saved, and what the bot found on its host.
const scheduleFixture = {
  id: "s1",
  name: "2時のエマ",
  enabled: true,
  time: "02:00",
  time_zone: "Asia/Tokyo",
  actions: [
    {
      type: "post",
      channel_id: "400000000000000001",
      text: "",
      file: "ema.png",
    },
    { type: "voice_clip", audio: "ema.wav" },
  ],
};
const scheduleAssets = [
  { name: "ema.mp4", kind: "video", size: 601074 },
  { name: "ema.png", kind: "image", size: 812345 },
  { name: "ema.wav", kind: "audio", size: 782020 },
];
// 自動アクション (#234): one saved, and what Discord said the server has.
const automationFixture = {
  id: "a1",
  name: "通知ロール",
  enabled: true,
  trigger: {
    type: "reaction_add",
    channel_id: "400000000000000001",
    message_id: "500000000000000001",
    emoji: "🔔",
  },
  actions: [{ type: "add_role", role_id: "600000000000000003" }],
};
const automationOptions = {
  roles: [
    {
      id: "600000000000000001",
      name: "モデレーター",
      problem: "management",
      above_bot: true,
    },
    {
      id: "600000000000000002",
      name: "古参",
      problem: null,
      above_bot: true,
    },
    {
      id: "600000000000000003",
      name: "通知",
      problem: null,
      above_bot: false,
    },
  ],
  voice_channels: [
    { id: "400000000000000009", name: "ロビー", category: null },
  ],
  emojis: [{ id: "700000000000000001", name: "ema", animated: false }],
  bot_manages_roles: true,
};
const scheduleChannels = [
  { id: "400000000000000001", name: "general", category: null },
  { id: "400000000000000002", name: "night-owls", category: "雑談" },
];
const forumChannels = [
  { id: "400000000000000003", name: "質問", category: null },
];

const catalog = {
  presets: [
    {
      id: "deepseek",
      provider: "deepseek",
      model: "DeepSeek V4",
      label: "DeepSeek / DeepSeek V4",
    },
    {
      id: "claude",
      provider: "anthropic",
      model: "Claude Opus",
      label: "Anthropic / Claude Opus",
    },
    {
      id: "gpt",
      provider: "codex_plus",
      model: "GPT",
      label: "Codex Plus / GPT",
    },
  ],
  // Include the legacy alias to verify new pickers do not offer it.
  efforts: ["low", "medium", "high", "max", "ultra"],
  exa: ["auto", "off"],
  roles: ["user", "premium", "admin"],
  triggers: ["hibana"],
};

/**
 * `canEdit` answers like the API since #166 (`can_edit` on a server's pages,
 * `can_manage` on the server list); left out, the answers have neither, as
 * the previous API's did.
 */
async function mockApi(page: Page, retainSettings = false, canEdit?: boolean) {
  const edit = canEdit === undefined ? {} : { can_edit: canEdit };
  const settingsByPath = new Map<string, Record<string, unknown>>();
  let appSettings: Record<string, unknown> = emptyAppSettings();
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body =
      request.method() === "PATCH" ||
      request.method() === "POST" ||
      request.method() === "PUT"
        ? request.postDataJSON()
        : undefined;
    if (body) writes.push({ path, body });
    let data: unknown;
    if (path === "/api/me")
      data = {
        id: "1",
        username: "xuanling",
        avatar: null,
        role: "admin",
        can_manage_users: true,
      };
    else if (path === "/api/guilds")
      data = {
        guilds:
          canEdit === undefined
            ? guilds
            : guilds.map((g) => ({ ...g, can_manage: canEdit })),
      };
    else if (path === "/api/catalog") data = catalog;
    // 全体の設定 (#161). A PATCH keeps what it wrote, like the API.
    else if (path === "/api/app-settings") {
      appSettings = { ...appSettings, ...body };
      data = {
        settings: appSettings,
        defaults: emptyAppSettings(),
        can_edit: true,
      };
    } else if (path === "/api/mcp-servers")
      data = { servers: [], can_edit: true, token_problem: null };
    else if (path === "/api/budget-fallback")
      data = {
        fallback: { preset: "claude", effort: "high" },
        threshold_usd: 10,
        threshold_range: { min_usd: 0, max_usd: 200, default_usd: 10 },
        presets: [
          { id: "claude", label: "Anthropic / Claude Opus", published: true },
        ],
        efforts: ["high"],
        can_edit: true,
        status: { configured: false },
      };
    // The models page also lists ChatGPT master accounts.
    else if (path === "/api/chatgpt/accounts") data = { accounts: [] };
    else if (path.endsWith("/settings")) {
      const saved = {
        ...emptyGuild(),
        selection: {
          provider: "deepseek",
          model: "DeepSeek V4",
          effort: "max",
        },
        effort: "max",
        ...(path === "/api/me/settings" ? { context: null } : {}),
        ...(retainSettings ? settingsByPath.get(path) : {}),
        ...body,
      };
      if (body?.persona !== undefined)
        saved.context =
          body.persona === null
            ? null
            : normalizeContext({
                persona: body.persona,
                text: body.context_text ?? saved.context?.text,
              });
      settingsByPath.set(path, saved);
      data = { settings: saved, ...edit };
    } else if (path.endsWith("/skills"))
      data = {
        skills: [
          {
            guild_id: "100",
            name: path.includes("200") ? "importable-skill" : "code-review",
            description: "変更内容を確認し、品質と保守性を評価します。",
            builtin: false,
            enabled: true,
            files: { "SKILL.md": btoa("# Code review\n\nReview changes.") },
          },
        ],
        commands: [],
        ...edit,
      };
    else if (path.endsWith("/artifacts"))
      data = {
        ...edit,
        sites: [
          {
            token: "example",
            guild_id: "100",
            channel_id: "100",
            url: "https://example.com/published/research-report",
            source_path: "research/report.html",
            created_at_unix: 1788652800,
            updated_at_unix: null,
            expires_at_unix: 1788825600,
            retention: "ttl",
            bytes: 1024,
            file_count: 1,
            permanent: false,
            pending: null,
          },
        ],
      };
    else if (path.endsWith("/schedules"))
      data = body
        ? { schedules: body.schedules, version: 2 }
        : {
            schedules: [scheduleFixture],
            assets: scheduleAssets,
            assets_reported_at: 1788652800000,
            can_edit: true,
          };
    else if (path.endsWith("/automations"))
      data = body
        ? { automations: body.automations, version: 2 }
        : { automations: [automationFixture], can_edit: true };
    else if (path.endsWith("/automation-options")) data = automationOptions;
    else if (path.endsWith("/exports"))
      data = body
        ? {
            ok: true,
            command: {
              id: 1,
              guild_id: "100",
              include_settings: Boolean(body.include_settings),
              created_at: 1788652800000,
              result: null,
            },
          }
        : {
            exports: [],
            limits: {
              max_raw_bytes: 1024 * 1024 * 1024,
              max_archive_bytes: 500 * 1024 * 1024,
              ttl_secs: 900,
              cooldown_secs: 60,
            },
            ...edit,
          };
    else if (path.endsWith("/channels"))
      data = { channels: scheduleChannels, forums: forumChannels };
    else if (path === "/api/users")
      data = {
        users: [
          { discord_id: "2", username: "workspace-member", role: "user" },
        ],
        assignable: ["user", "premium"],
      };
    else throw new Error(`Unexpected API request: ${path}`);
    await route.fulfill({ json: data });
  });
  return writes;
}

// Give each viewport/scope its own browser context and timeout. Reload checks
// across all four combinations can exceed 30 seconds on shared CI runners.
for (const [url, path, scope] of [
  ["/g/100", "/api/guilds/100/settings", "guild"],
  ["/me", "/api/me/settings", "personal"],
] as const) {
  for (const width of [1440, 390]) {
    test(`Jev modes toggle independently and persist: ${scope}, ${width}px`, async ({
      page,
    }) => {
      const writes = await mockApi(page, true);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url);
      for (const [name, key] of [
        ["Jev 判定", "jev_enabled"],
        ["Jev 行動選択モード", "jev_task_enabled"],
      ] as const) {
        const control = page.getByRole("group", { name, exact: true });
        const other = page.getByRole("group", {
          name: name === "Jev 判定" ? "Jev 行動選択モード" : "Jev 判定",
          exact: true,
        });
        const initial = key === "jev_enabled";
        await expect(
          control.getByRole("button", {
            name: initial ? "ON" : "OFF",
            exact: true,
          }),
        ).toHaveAttribute("aria-pressed", "true");
        await expect(control.getByRole("button")).toHaveCount(
          scope === "personal" ? 3 : 2,
        );
        for (const value of [!initial, initial]) {
          const label = value ? "ON" : "OFF";
          const count = writes.length;
          await control
            .getByRole("button", { name: label, exact: true })
            .click();
          await expect(
            control.getByRole("button", { name: label, exact: true }),
          ).toHaveAttribute("aria-pressed", "true");
          await expect
            .poll(() =>
              writes
                .slice(count)
                .some((w) => w.path === path && w.body[key] === value),
            )
            .toBe(true);
          await expect(
            other.getByRole("button", {
              name: initial ? "OFF" : "ON",
              exact: true,
            }),
          ).toHaveAttribute("aria-pressed", "true");
          await page.reload();
          await expect(
            control.getByRole("button", { name: label, exact: true }),
          ).toHaveAttribute("aria-pressed", "true");
        }
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    });
  }
}

test("personal defaults follow the server until a control is changed", async ({
  page,
}) => {
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  let settings: Record<string, unknown> = {
    selection: null,
    effort: null,
    service_tier: null,
    subagent_enabled: null,
    ultra_mode: null,
    multi_agent: null,
    multi_agent_roles: null,
    subagent_model: null,
    subagent_effort: null,
    jev_enabled: null,
    jev_task_enabled: null,
    context: null,
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body =
      request.method() === "PATCH" ? request.postDataJSON() : undefined;
    if (body) {
      writes.push({ path, body });
      settings = { ...settings, ...body };
      if (body.preset === "reset")
        settings = { ...settings, selection: null, effort: null };
      if (typeof body.preset === "string" && body.preset !== "reset") {
        const preset = catalog.presets.find((p) => p.id === body.preset);
        if (preset)
          settings.selection = {
            provider: preset.provider,
            model: preset.model,
            effort: "max",
          };
      }
      if (body.effort !== undefined) settings.effort = body.effort;
    }
    const data =
      path === "/api/me"
        ? {
            id: "1",
            username: "xuanling",
            avatar: null,
            role: "admin",
            can_manage_users: true,
          }
        : path === "/api/catalog"
          ? catalog
          : path === "/api/me/settings"
            ? { settings }
            : { guilds };
    await route.fulfill({ json: data });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/me");
  const mode = page.getByRole("radiogroup", {
    name: "サブエージェント",
    exact: true,
  });
  await expect(
    mode.getByRole("radio", { name: /^デフォルト/ }),
  ).toHaveAttribute("aria-checked", "true");
  // The model follows the server: the card says so, and the picker has デフォルト chosen.
  await expect(
    page.locator('[data-row="me-preset"] .model-card'),
  ).toContainText("デフォルト");
  await page.getByRole("button", { name: "モデルを変更" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "モデルを選ぶ" })
      .getByRole("button", { name: /^デフォルト/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(
    page
      .getByRole("group", { name: "Jev 判定" })
      .getByRole("button", { name: "デフォルト", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await mode.getByRole("radio", { name: /^multi/ }).click();
  await expect
    .poll(() =>
      writes.some(
        (w) => w.body.multi_agent === true && w.body.subagent_enabled === true,
      ),
    )
    .toBe(true);
  await expect(
    page.getByText("役割ごとの設定はサーバーに従っています。"),
  ).toBeVisible();
  await mode.getByRole("radio", { name: /^デフォルト/ }).click();
  await expect
    .poll(() =>
      writes.some(
        (w) =>
          w.body.subagent_enabled === null &&
          w.body.ultra_mode === null &&
          w.body.multi_agent === null,
      ),
    )
    .toBe(true);
  await page
    .getByRole("group", { name: "Jev 判定" })
    .getByRole("button", { name: "OFF", exact: true })
    .click();
  await expect
    .poll(() => writes.some((w) => w.body.jev_enabled === false))
    .toBe(true);
  await page
    .getByRole("group", { name: "Jev 判定" })
    .getByRole("button", { name: "デフォルト", exact: true })
    .click();
  await expect
    .poll(() =>
      writes.some(
        (w) => w.path === "/api/me/settings" && w.body.jev_enabled === null,
      ),
    )
    .toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(mode.getByRole("radio", { name: /^デフォルト/ })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("MCP on/off saves on the server's page and the endpoint on 全体の設定 (#161), on desktop and mobile", async ({
  page,
}) => {
  const writes = await mockApi(page);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    // The link from the one-page layout still works: it lands on the page that now holds MCP.
    await page.goto("/g/100#mcp");
    await expect(page).toHaveURL(/\/g\/100\/tools#mcp$/);
    await page.reload();
    await expect(page.getByRole("link", { name: "速度 / 検証" })).toHaveCount(
      0,
    );
    await expect(page.locator("#runtime")).toHaveCount(0);
    await expect(page.getByRole("group", { name: "fast" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "verify" })).toHaveCount(0);
    // The endpoint is one for every server now.
    await expect(
      page.getByRole("textbox", { name: "MCP サーバー URL" }),
    ).toHaveCount(0);
    await page
      .locator("#mcp")
      .getByRole("button", { name: "OFF", exact: true })
      .click();
    await expect
      .poll(() =>
        writes.some(
          (write) =>
            write.path === "/api/guilds/100/settings" &&
            write.body.mcp_enabled === false,
        ),
      )
      .toBe(true);
    await page.locator("#mcp").scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/mcp-${width}.png`,
      animations: "disabled",
    });

    await page.locator(".moved-note").getByRole("link").click();
    await expect(page).toHaveURL(/\/settings$/);
    const input = page.getByRole("textbox", { name: "MCP サーバー URL" });
    // The mock keeps what the first width saved, as the API would.
    await expect(input).toHaveValue(
      width === 1440 ? "" : "https://example.com/mcp-1440",
    );
    await input.fill(`https://example.com/mcp-${width}`);
    await input.press("Tab");
    await expect
      .poll(() =>
        writes.some(
          (write) =>
            write.path === "/api/app-settings" &&
            write.body.mcp_url === `https://example.com/mcp-${width}`,
        ),
      )
      .toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/app-settings-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
    if (width === 390) {
      // Emptied, no MCP server is shared by every server and DM.
      await input.fill("");
      await input.press("Tab");
      await expect
        .poll(() => writes.at(-1)?.body)
        .toMatchObject({ mcp_url: "" });
      await expect(input).toHaveValue("");
    }
  }
});

test("全体の設定 saves a typed value on Enter, once (#218)", async ({
  page,
}) => {
  const writes = await mockApi(page);
  await page.goto("/settings");
  const sent = () => writes.filter((w) => w.path === "/api/app-settings");
  for (const [field, value, body] of [
    ["temperature", "1.2", { temperature: 1.2 }],
    ["スレッド履歴の保持（秒）", "7200", { thread_history_max_age_secs: 7200 }],
    [
      "要約を始める大きさ（トークン）",
      "50000",
      { thread_compaction_tokens: 50000 },
    ],
    [
      "MCP サーバー URL",
      "https://example.com/mcp",
      { mcp_url: "https://example.com/mcp" },
    ],
    ["MCP サーバー URL", "", { mcp_url: "" }],
  ] as const) {
    const before = sent().length;
    const input = page.getByLabel(field, { exact: true });
    await input.fill(value);
    await input.press("Enter");
    await expect.poll(() => sent().at(-1)?.body).toEqual(body);
    // Leaving the field afterwards sends nothing more.
    await input.focus();
    await input.press("Tab");
    expect(sent()).toHaveLength(before + 1);
  }
  // A value the field refuses is not sent, and the field says why.
  const url = page.getByRole("textbox", { name: "MCP サーバー URL" });
  const before = sent().length;
  await url.fill("not a url");
  await url.press("Enter");
  await expect(url).toBeFocused();
  expect(sent()).toHaveLength(before);
});

test("全体の設定 shows a member below Moderator the values without letting them change any (#161)", async ({
  page,
}) => {
  const writes = await mockApi(page);
  await page.route("**/api/app-settings", (route) =>
    route.fulfill({
      json: {
        settings: { ...emptyAppSettings(), exa_mode: "off" },
        defaults: emptyAppSettings(),
        can_edit: false,
      },
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/settings");
  await expect(
    page.getByRole("heading", { name: "全体の設定", level: 1 }),
  ).toBeVisible();
  await expect(page.locator(".app-fields-note")).toHaveText(
    "変更できるのは Moderator と Administrator です。",
  );
  const exa = page.getByRole("combobox", { name: "exa", exact: true });
  await expect(exa).toHaveText("off");
  await expect(exa).toBeDisabled();
  await expect(
    page.getByRole("spinbutton", { name: "temperature" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("textbox", { name: "MCP サーバー URL" }),
  ).toBeDisabled();
  await expect(
    page
      .locator('[data-row="a-filler"]')
      .getByRole("button", { name: "OFF", exact: true }),
  ).toBeDisabled();
  expect(writes.filter((w) => w.path === "/api/app-settings")).toEqual([]);
});

test("responsive pages, theme persistence, and account menu", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockApi(page);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of [
      "/",
      "/g/100",
      "/me",
      "/skills",
      "/artifacts",
      "/models",
      "/users",
    ]) {
      await page.goto(path);
      await expect(page.locator("h1")).toBeVisible();
      await expect(page.locator(".skeleton")).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    await page.goto("/");
    await page.screenshot({
      path: `test-results/servers-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  // Narrow screens have no drawer (#204): the header's nav is a strip on a second
  // row that scrolls sideways, and it brings the page it is on into view.
  const nav = page.getByRole("navigation", { name: "メイン", exact: true });
  await expect(nav).toBeVisible();
  await expect(
    page.getByRole("button", { name: "ナビゲーションを開く" }),
  ).toHaveCount(0);
  const last = nav.getByRole("link", { name: "モデル", exact: true });
  await expect(last).not.toBeInViewport();
  await page.goto("/models");
  await expect(last).toHaveAttribute("aria-current", "page");
  await expect(last).toBeInViewport();
  // A server's pages are reached from the tab strip under its heading.
  await nav.getByRole("link", { name: "サーバー", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("link", { name: /Design workspace/ }).click();
  await page
    .getByRole("navigation", { name: "サーバーのページ" })
    .getByRole("link", { name: "スキル" })
    .click();
  await expect(page).toHaveURL(/\/g\/100\/skills$/);
  await page.getByRole("button", { name: "外観を変更" }).click();
  await page.getByRole("menuitemradio", { name: "ダーク" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({
    path: "test-results/skills-dark-mobile.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "アカウントメニュー" }).click();
  await expect(
    page.getByRole("menuitem", { name: "ログアウト" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "アカウントメニュー" }),
  ).toBeFocused();
  expect(errors).toEqual([]);
});

test("dropdown selection saves and nested modal dropdown restores focus", async ({
  page,
}) => {
  const writes = await mockApi(page);
  await page.goto("/g/100");
  await expect(page.locator("#advisor, #routing, #router")).toHaveCount(0);
  await expect(page.getByText(/Advisor|ルーティング/)).toHaveCount(0);
  const effort = page.getByRole("combobox", { name: "effort", exact: true });
  await effort.click();
  await page.getByRole("option", { name: "high", exact: true }).click();
  await expect
    .poll(() => writes.some((write) => write.body.effort === "high"))
    .toBe(true);
  await expect(effort).toBeFocused();
  await page.screenshot({ path: "test-results/settings.png", fullPage: true });
  await page.goto("/skills");
  const trigger = page.getByRole("button", { name: "インポート", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "他サーバーからインポート" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox").first().click();
  await page.getByRole("option", { name: "開発コミュニティ" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox").last()).toBeEnabled();
  await dialog.getByRole("combobox").last().click();
  await expect(
    page.getByRole("option", { name: "importable-skill" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/import-dropdown.png",
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await trigger.click();
  await dialog.getByRole("combobox").last().click();
  await expect(
    page.getByRole("option", { name: "importable-skill" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/import-mobile.png",
    animations: "disabled",
  });
  await page.getByRole("option", { name: "importable-skill" }).click();
  await dialog.getByRole("button", { name: "コピー", exact: true }).click();
  await expect
    .poll(() =>
      writes.some(
        (write) =>
          write.body.action === "import" &&
          write.body.source_guild_id === "200" &&
          write.body.name === "importable-skill",
      ),
    )
    .toBe(true);
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "code-review を削除" }).click();
  await page.getByRole("button", { name: "キャンセル" }).click();
  expect(writes.some((write) => write.body.action === "delete")).toBe(false);
});

test("login and keyboard dropdown navigation", async ({ page }) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 401, json: { error: "Unauthorized" } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await expect(
    page.getByRole("link", { name: "Discord でログイン" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "外観を変更" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.screenshot({ path: "test-results/login-mobile.png" });
});

test("capture review gallery", async ({ page }) => {
  test.skip(
    process.env.CAPTURE_GALLERY !== "1",
    "Run with CAPTURE_GALLERY=1 to export the complete review gallery.",
  );
  test.setTimeout(180_000);
  await mockApi(page);
  const directory = "test-results/gallery";
  await mkdir(directory, { recursive: true });
  const manifest: { group: string; title: string; file: string }[] = [];
  let group = "";
  async function capture(name: string, title: string, fullPage = true) {
    const file = `${group}-${name}.png`;
    await page.screenshot({
      path: `${directory}/${file}`,
      fullPage,
      animations: "disabled",
    });
    manifest.push({ group, title, file });
  }
  const routes = [
    ["servers", "/", "サーバー一覧"],
    ["guild-agent", "/g/100", "サーバー設定: エージェント"],
    ["guild-tools", "/g/100/tools", "サーバー設定: ツールと挙動"],
    ["guild-context", "/g/100/context", "サーバー設定: ペルソナ"],
    ["guild-artifacts", "/g/100/artifacts", "サーバー設定: 成果物"],
    ["personal-settings", "/me", "マイ設定"],
    ["skills", "/g/100/skills", "サーバー設定: スキル"],
    ["artifacts", "/artifacts", "成果物一覧"],
    ["models", "/models", "モデル管理"],
    ["users", "/users", "ユーザー管理"],
    ["not-found", "/not-found", "404"],
  ];
  for (const theme of ["light", "dark"]) {
    for (const device of ["desktop", "mobile"]) {
      group = `${theme}-${device}`;
      await page.setViewportSize(
        device === "desktop"
          ? { width: 1440, height: 1000 }
          : { width: 390, height: 844 },
      );
      await page.goto("/");
      await page.evaluate(
        (theme) => localStorage.setItem("hibana-theme", theme),
        theme,
      );
      for (const [name, path, title] of routes) {
        await page.goto(path);
        await expect(page.locator("h1")).toBeVisible();
        await expect(page.locator(".skeleton")).toHaveCount(0);
        if (path === "/g/100/skills")
          await expect(
            page.getByRole("button", { name: "code-review", exact: true }),
          ).toBeVisible();
        await capture(name, title);
      }
      const unauthorized = async (route: import("@playwright/test").Route) =>
        route.fulfill({ status: 401, json: { error: "Unauthorized" } });
      await page.route("**/api/me", unauthorized);
      await page.goto("/login");
      await expect(
        page.getByRole("link", { name: "Discord でログイン" }),
      ).toBeVisible();
      await capture("login", "ログイン");
      await page.unroute("**/api/me", unauthorized);
    }
  }
  for (const device of ["desktop", "mobile"]) {
    const theme = device === "desktop" ? "light" : "dark";
    group = `overlays-${device}`;
    await page.setViewportSize(
      device === "desktop"
        ? { width: 1440, height: 1000 }
        : { width: 390, height: 844 },
    );
    await page.evaluate(
      (theme) => localStorage.setItem("hibana-theme", theme),
      theme,
    );
    await page.goto("/");
    await page.getByRole("button", { name: "外観を変更" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await capture("theme", "外観メニュー", false);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "アカウントメニュー" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await capture("account", "アカウントメニュー", false);
    await page.keyboard.press("Escape");
    if (device === "mobile") {
      // No drawer (#204): the nav strip scrolled to its end.
      await page
        .getByRole("navigation", { name: "メイン", exact: true })
        .getByRole("link", { name: "モデル", exact: true })
        .scrollIntoViewIfNeeded();
      await capture("navigation", "モバイルナビゲーション", false);
    }
    await page.goto("/g/100");
    await expect(page.locator("#advisor, #routing, #router")).toHaveCount(0);
    await expect(page.getByText(/Advisor|ルーティング/)).toHaveCount(0);
    const effort = page.getByRole("combobox", { name: "effort", exact: true });
    await effort.click();
    await expect(
      page.getByRole("option", { name: "high", exact: true }),
    ).toBeVisible();
    await capture("select", "設定ドロップダウン", false);
    await page.getByRole("option", { name: "high", exact: true }).click();
    await expect(page.locator(".topbar").getByRole("status")).toContainText(
      "保存済み",
    );
    await capture("saved", "保存の表示", false);
    await page
      .getByRole("button", { name: "検索・移動（コマンドパレット）" })
      .click();
    await expect(
      page.getByRole("dialog", { name: "コマンドパレット" }),
    ).toBeVisible();
    await capture("palette", "コマンドパレット", false);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "モデルを変更" }).click();
    await expect(
      page.getByRole("dialog", { name: "モデルを選ぶ" }),
    ).toBeVisible();
    await capture("model-picker", "モデルを選ぶダイアログ", false);
    await page.keyboard.press("Escape");
    await page.goto("/g/100/skills");
    await page.getByRole("button", { name: "作成", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await capture("create-skill", "スキル作成ダイアログ", false);
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.getByRole("button", { name: "インポート", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await capture("import-skill", "スキルインポートダイアログ", false);
    await dialog
      .getByRole("combobox", { name: "コピー元サーバー", exact: true })
      .click();
    await expect(
      page.getByRole("option", { name: "開発コミュニティ" }),
    ).toBeVisible();
    await capture("nested-select", "ダイアログ内ドロップダウン", false);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page
      .getByRole("button", { name: "code-review", exact: true })
      .click();
    await expect(dialog).toBeVisible();
    await capture("preview-skill", "スキルプレビューダイアログ", false);
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.getByRole("button", { name: "code-review を削除" }).click();
    await expect(dialog).toBeVisible();
    await capture("delete-skill", "スキル削除確認ダイアログ", false);
    await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  }
  await writeFile(
    `${directory}/manifest.json`,
    JSON.stringify(manifest, null, 2),
  );
});

test("subagent model and effort policies save independently on desktop and mobile", async ({
  page,
}) => {
  const writes = await mockApi(page, true);
  for (const [url, path, width] of [
    ["/g/100", "/api/guilds/100/settings", 1440],
    ["/me", "/api/me/settings", 390],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url);
    await expect(page.locator("body")).not.toContainText("継承");
    for (const [label, mode] of [
      ["同一（親エージェントと同じ）", "same"],
      ["任意（エージェントが選択）", "auto"],
      ["固定（指定したモデル）", "fixed"],
    ] as const) {
      await page
        .getByRole("combobox", { name: "サブエージェントのモデル選択方式" })
        .click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await expect
        .poll(() =>
          writes.some(
            (w) =>
              w.path === path &&
              (w.body.subagent_model as { mode?: string })?.mode === mode,
          ),
        )
        .toBe(true);
    }
    await page.getByRole("button", { name: /^固定モデル:/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: /GPT/ }).click();
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            w.path === path &&
            (w.body.subagent_model as { preset?: string })?.preset === "gpt",
        ),
      )
      .toBe(true);
    await page
      .getByRole("combobox", { name: "サブエージェントの effort 選択方式" })
      .click();
    await page
      .getByRole("option", { name: "固定（指定した effort）", exact: true })
      .click();
    await page
      .getByRole("combobox", { name: "サブエージェントの固定 effort" })
      .click();
    await page.getByRole("option", { name: "high", exact: true }).click();
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            w.path === path &&
            (w.body.subagent_effort as { effort?: string })?.effort === "high",
        ),
      )
      .toBe(true);
    await expect(
      page.getByRole("button", { name: /^固定モデル:/ }),
    ).toContainText("GPT");
    for (const label of [
      "任意（エージェントが選択）",
      "同一（親エージェントと同じ）",
    ]) {
      await page
        .getByRole("combobox", { name: "サブエージェントの effort 選択方式" })
        .click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await expect(
        page.getByRole("combobox", { name: "サブエージェントの固定 effort" }),
      ).toHaveCount(0);
    }
    for (const name of [
      "サブエージェントのモデル選択方式",
      "サブエージェントの effort 選択方式",
    ]) {
      await page.getByRole("combobox", { name, exact: true }).click();
      await page
        .getByRole("option", {
          name: "任意（エージェントが選択）",
          exact: true,
        })
        .click();
    }
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            w.path === path &&
            (w.body.subagent_model as { mode?: string })?.mode === "auto",
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            w.path === path &&
            (w.body.subagent_effort as { mode?: string })?.mode === "auto",
        ),
      )
      .toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

for (const [url, path, scope] of [
  ["/g/100", "/api/guilds/100/settings", "guild"],
  ["/me", "/api/me/settings", "personal"],
] as const) {
  for (const width of [1440, 390]) {
    test(`Subagent modes preserve selected effort and Jev settings: ${scope}, ${width}px`, async ({
      page,
    }) => {
      const writes = await mockApi(page, true);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url);
      const mode = page.getByRole("radiogroup", {
        name: "サブエージェント",
        exact: true,
      });
      const effort = page.getByRole("combobox", {
        name: "effort",
        exact: true,
      });
      await expect(mode.getByRole("radio", { checked: true })).toHaveText(
        /^on/,
      );
      await effort.click();
      await expect(
        page.getByRole("option", { name: "ultra", exact: true }),
      ).toHaveCount(0);
      await page.getByRole("option", { name: "low", exact: true }).click();
      await expect
        .poll(() =>
          writes.some((w) => w.path === path && w.body.effort === "low"),
        )
        .toBe(true);
      for (const [label, enabled, ultra, multi] of [
        ["ultra", true, true, false],
        ["multi", true, true, true],
        ["off", false, false, false],
        ["on", true, false, false],
      ] as const) {
        const count = writes.length;
        await mode
          .getByRole("radio", { name: new RegExp(`^${label}`) })
          .click();
        // Every choice writes all three switches, so leaving multi clears it.
        await expect
          .poll(() =>
            writes
              .slice(count)
              .some(
                (w) =>
                  w.path === path &&
                  w.body.ultra_mode === ultra &&
                  w.body.subagent_enabled === enabled &&
                  w.body.multi_agent === multi,
              ),
          )
          .toBe(true);
        await page.reload();
        await expect(mode.getByRole("radio", { checked: true })).toHaveText(
          new RegExp(`^${label}`),
        );
        // Role overrides only exist for the Multi-Agent team.
        await expect(
          page.getByRole("combobox", { name: "検証のモデル" }),
        ).toHaveCount(multi ? 1 : 0);
        await expect(effort).toHaveText("low");
        for (const name of ["Jev 判定", "Jev 行動選択モード"])
          await expect(
            page.getByRole("group", { name, exact: true }).getByRole("button", {
              name: name === "Jev 判定" ? "ON" : "OFF",
              exact: true,
            }),
          ).toHaveAttribute("aria-pressed", "true");
      }
      await mode.getByRole("radio", { name: /^multi/ }).click();
      await expect(
        page.getByText(
          "サブエージェントが multi のときは並列の分担を優先するため使用しません。",
          { exact: false },
        ),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    });
  }
}

test("guild settings show the authorized server name and icon on direct navigation", async ({
  page,
}) => {
  await mockApi(page);
  await page.route("**/api/guilds", (route) =>
    route.fulfill({
      json: { guilds: [{ ...guilds[0], icon: "fixture-icon" }, guilds[1]] },
    }),
  );
  await page.route("https://cdn.discordapp.com/icons/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="blue"/></svg>',
    }),
  );
  await page.goto("/g/100");
  await expect(
    page.getByRole("heading", { name: "Design workspace", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".guild-heading img")).toHaveAttribute(
    "src",
    /\/icons\/100\/fixture-icon/,
  );
  await expect(page).toHaveTitle(/Design workspace/);
  await page.goto("/g/200");
  await expect(
    page.getByRole("heading", { name: "開発コミュニティ", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".guild-heading .avatar")).toHaveText("開");
});

for (const [url, path] of [
  ["/g/100", "/api/guilds/100/settings"],
  ["/me", "/api/me/settings"],
]) {
  test(`Service Tier saves and survives reload: ${url}`, async ({ page }) => {
    const writes = await mockApi(page, true);
    await page.goto(url!);
    const tier = page.getByRole("combobox", {
      name: "Service Tier",
      exact: true,
    });
    await expect(tier).toHaveText("auto");
    for (const value of ["priority", "flex", "ultrafast", "default", "auto"]) {
      const count = writes.length;
      await tier.click();
      await page.getByRole("option", { name: value, exact: true }).click();
      await expect
        .poll(() =>
          writes
            .slice(count)
            .some((w) => w.path === path && w.body.service_tier === value),
        )
        .toBe(true);
      await page.reload();
      await expect(tier).toHaveText(value);
    }
  });
}

for (const [url, path, width] of [
  ["/g/100", "/api/guilds/100/settings", 1440],
  ["/me", "/api/me/settings", 390],
] as const)
  test(`Multi-Agent role overrides save per role and show the effective model: ${width}px`, async ({
    page,
  }) => {
    const writes = await mockApi(page, true);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url);
    await page
      .getByRole("radiogroup", { name: "サブエージェント" })
      .getByRole("radio", { name: /^multi/ })
      .click();
    // Only the reviewer on another model: the others keep the common policy.
    await page.getByRole("combobox", { name: "検証のモデル" }).click();
    await page.getByRole("option", { name: "固定", exact: true }).click();
    await page.getByRole("button", { name: /^検証の固定モデル:/ }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /Claude Opus/ })
      .click();
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            w.path === path &&
            JSON.stringify(
              (w.body.multi_agent_roles as Record<string, unknown>)?.reviewer,
            ) ===
              JSON.stringify({
                model: { mode: "fixed", preset: "claude" },
                effort: { mode: "default" },
              }),
        ),
      )
      .toBe(true);
    await expect(page.getByLabel("検証の実際の設定")).toContainText(
      "Claude Opus",
    );
    await expect(page.getByLabel("作成の実際の設定")).toContainText(
      "DeepSeek V4（任意）",
    );
    await page.getByRole("combobox", { name: "調査の effort" }).click();
    await page.getByRole("option", { name: "固定", exact: true }).click();
    await page.getByRole("combobox", { name: "調査の固定 effort" }).click();
    await page.getByRole("option", { name: "low", exact: true }).click();
    await expect(page.getByLabel("調査の実際の設定")).toContainText("low");
    const last = writes
      .filter((w) => w.path === path && w.body.multi_agent_roles)
      .at(-1)!.body.multi_agent_roles as Record<
      string,
      { model: { mode: string } }
    >;
    // The reviewer override survives the explorer edit.
    expect(last.reviewer!.model.mode).toBe("fixed");
    await page.reload();
    await expect(page.getByLabel("検証の実際の設定")).toContainText(
      "Claude Opus",
    );
    await page.getByRole("combobox", { name: "検証のモデル" }).click();
    await page.getByRole("option", { name: "親と同じ", exact: true }).click();
    await expect(page.getByLabel("検証の実際の設定")).toContainText(
      "DeepSeek V4",
    );
    await expect(
      page.getByRole("button", { name: /^検証の固定モデル:/ }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });

/* ============================================================
   Layout introduced with the redesign (#61): six pages per server,
   the command palette, the server switcher and how a save is shown.
   ============================================================ */

test("server settings are split into pages, reachable from the tab strip at every width", async ({
  page,
}) => {
  await mockApi(page);
  let settingsReads = 0;
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      new URL(request.url()).pathname === "/api/guilds/100/settings"
    )
      settingsReads += 1;
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100");
  const nav = page.getByRole("navigation", { name: "メイン", exact: true });
  const tabs = page.getByRole("navigation", { name: "サーバーのページ" });
  // One heading that only that page has.
  const headings: Record<string, string> = {
    "": "/switch モデル",
    tools: "MCP",
    context: "ペルソナ",
    skills: "スキル",
    artifacts: "成果物",
    schedules: "定時アクション",
    automations: "自動アクション",
    data: "データ",
  };
  await expect(
    page.getByRole("heading", { name: "/switch モデル", level: 2 }),
  ).toBeVisible();
  const readsAfterLoad = settingsReads;
  // There is no sidebar (#204): the tab strip under the server's heading is shown
  // at every width, and the header's nav marks サーバー as where the page belongs.
  await expect(tabs).toBeVisible();
  await expect(
    nav.getByRole("link", { name: "サーバー", exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(0);
  for (const p of GUILD_PAGES) {
    const link = tabs.getByRole("link", { name: p.label, exact: true });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${guildPath("100", p.path)}$`));
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(
      page.getByRole("heading", { name: "Design workspace", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: headings[p.path]!,
        level: 2,
        exact: true,
      }),
    ).toBeVisible();
    await expect(page).toHaveTitle(`Design workspace · ${p.label} · Hibana`);
  }
  // The pages share one copy of the settings: moving between them does not load it again.
  expect(settingsReads).toBe(readsAfterLoad);

  // Narrow screens: the same strip, scrolling sideways inside itself.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toBeVisible();
  await expect(tabs.getByRole("link")).toHaveText(
    GUILD_PAGES.map((p) => p.label),
  );
  await tabs.getByRole("link", { name: "ツールと挙動" }).click();
  await expect(page).toHaveURL(/\/g\/100\/tools$/);
  await expect(
    tabs.getByRole("link", { name: "ツールと挙動" }),
  ).toHaveAttribute("aria-current", "page");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

// The first of the six pages is covered with the other routes in "responsive pages";
// the others get their own test so that one stays within its time on CI (#56).
test("the pages split off from server settings fit every width", async ({
  page,
}) => {
  await mockApi(page);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const p of GUILD_PAGES.filter((p) => p.path !== "")) {
      await page.goto(guildPath("100", p.path));
      await expect(
        page.getByRole("heading", { name: "Design workspace", level: 1 }),
      ).toBeVisible();
      await expect(page.locator(".skeleton")).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `${p.label} at ${width}px`,
      ).toBe(true);
    }
  }
});

test("scheduled actions: a new one is filled in and the whole list is saved", async ({
  page,
}) => {
  const writes = await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100/schedules");
  const saved = page.getByRole("listitem", { name: "2時のエマ" });
  await expect(saved.getByLabel("毎日")).toHaveValue("02:00");
  await expect(saved.getByRole("combobox", { name: "チャンネル" })).toHaveText(
    /#general/,
  );
  await expect(saved.getByRole("combobox", { name: "音声" })).toHaveText(
    /ema\.wav/,
  );
  const save = page.getByRole("button", { name: "保存", exact: true });
  await expect(save).toBeDisabled();

  await page.getByRole("button", { name: "追加", exact: true }).click();
  const added = page.getByRole("listitem", { name: "定時アクション 2" });
  await added.getByLabel("名前").fill("朝");
  const morning = page.getByRole("listitem", { name: "朝" });
  await morning.getByLabel("毎日").fill("07:30");
  await morning.getByRole("combobox", { name: "チャンネル" }).click();
  await page.getByRole("option", { name: "雑談 / #night-owls" }).click();
  await morning.getByRole("combobox", { name: "添付（画像・動画）" }).click();
  // Audio is never offered as an attachment.
  await expect(page.getByRole("option", { name: /ema\.wav/ })).toHaveCount(0);
  await page.getByRole("option", { name: /ema\.mp4/ }).click();
  await morning.getByRole("button", { name: "通話中なら音声" }).click();
  await expect(page.getByText("未保存の変更があります")).toBeVisible();
  await save.click();
  await expect(page.getByText("保存しました。")).toBeVisible();

  const put = writes.find((w) => w.path === "/api/guilds/100/schedules");
  expect(put?.body.schedules).toEqual([
    scheduleFixture,
    {
      id: expect.any(String),
      name: "朝",
      enabled: true,
      time: "07:30",
      time_zone: "Asia/Tokyo",
      actions: [
        {
          type: "post",
          channel_id: "400000000000000002",
          text: "",
          file: "ema.mp4",
        },
        { type: "voice_clip", audio: "ema.wav" },
      ],
    },
  ]);
  await expect(save).toBeDisabled();
});

test("scheduled actions: without Manage Server they are shown and cannot be changed", async ({
  page,
}) => {
  await mockApi(page);
  await page.route("**/api/guilds/100/schedules", (route) =>
    route.fulfill({
      json: {
        schedules: [scheduleFixture],
        assets: scheduleAssets,
        assets_reported_at: null,
        can_edit: false,
      },
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/g/100/schedules");
  await expect(page.getByRole("alert")).toContainText("サーバー管理");
  await expect(
    page.getByRole("button", { name: "追加", exact: true }),
  ).toBeDisabled();
  const saved = page.getByRole("listitem", { name: "2時のエマ" });
  await expect(saved.getByLabel("毎日")).toBeDisabled();
  await expect(
    page.getByText("bot からの一覧はまだ届いていません"),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("automations: a reaction role is made from a message link, and the whole list is saved", async ({
  page,
}) => {
  const writes = await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const guild = "100000000000000001";
  await page.goto(`/g/${guild}/automations`);
  const saved = page.getByRole("listitem", { name: "通知ロール" });
  await expect(saved.getByLabel("メッセージのリンク")).toHaveValue(
    `https://discord.com/channels/${guild}/400000000000000001/500000000000000001`,
  );
  await expect(saved.getByRole("combobox", { name: "ロール" })).toHaveText(
    /@通知/,
  );
  const save = page.getByRole("button", { name: "保存", exact: true });
  await expect(save).toBeDisabled();

  await page.getByRole("button", { name: "追加", exact: true }).click();
  await page
    .getByRole("listitem", { name: "自動アクション 2" })
    .getByLabel("名前")
    .fill("外したら");
  const added = page.getByRole("listitem", { name: "外したら" });
  await added.getByRole("combobox", { name: "きっかけ" }).click();
  await page.getByRole("option", { name: "リアクションを外した" }).click();
  const link = added.getByLabel("メッセージのリンク");
  // A link of another server is told apart, and not saved.
  await link.fill(
    "https://discord.com/channels/100000000000000002/400000000000000001/500000000000000002",
  );
  await expect(page.getByRole("alert")).toContainText(
    "このサーバーのメッセージのリンク",
  );
  await expect(save).toBeDisabled();
  await link.fill(
    `https://ptb.discord.com/channels/${guild}/400000000000000002/500000000000000002`,
  );
  const emoji = added.getByLabel("絵文字", { exact: true });
  await emoji.fill("ema");
  await expect(page.getByRole("alert")).toContainText("絵文字ではありません");
  await emoji.fill("<:ema:700000000000000001>");
  await added.getByRole("combobox", { name: "ロール" }).click();
  // A role with power over the server is shown with the reason, and not offered.
  await expect(
    page.getByRole("option", { name: /モデレーター.*管理系の権限/ }),
  ).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("option", { name: "@古参" }).click();
  await expect(added.getByText("bot のロールより上にある")).toBeVisible();
  await added.getByRole("button", { name: "投稿" }).click();
  await added.getByLabel("本文").fill("{user} またね");
  await save.click();
  await expect(page.getByText("保存しました")).toBeVisible();

  const put = writes.find((w) => w.path === `/api/guilds/${guild}/automations`);
  expect(put?.body.automations).toEqual([
    automationFixture,
    {
      id: expect.any(String),
      name: "外したら",
      enabled: true,
      trigger: {
        type: "reaction_remove",
        channel_id: "400000000000000002",
        message_id: "500000000000000002",
        emoji: "<:ema:700000000000000001>",
      },
      actions: [
        { type: "add_role", role_id: "600000000000000002" },
        { type: "post", channel_id: null, text: "{user} またね" },
      ],
    },
  ]);
  await expect(save).toBeDisabled();
});

test("automations: one message offers a role for each emoji (#236)", async ({
  page,
}) => {
  const writes = await mockApi(page);
  const guild = "100000000000000001";
  await page.goto(`/g/${guild}/automations`);
  // What a reaction added gave is carried over when the kind is changed.
  const card = page.getByRole("listitem", { name: "通知ロール" });
  await card.getByRole("combobox", { name: "きっかけ" }).click();
  await page
    .getByRole("option", { name: "リアクションでロールを選ぶ" })
    .click();
  const first = card.getByRole("listitem", { name: "1 組目" });
  await expect(first.getByLabel("絵文字")).toHaveValue("🔔");
  await expect(first.getByRole("combobox", { name: "ロール" })).toHaveText(
    /@通知/,
  );
  await expect(
    card.getByRole("button", { name: "投稿", exact: true }),
  ).toHaveCount(0);

  await card.getByRole("button", { name: "絵文字とロールの組" }).click();
  const second = card.getByRole("listitem", { name: "2 組目" });
  const save = page.getByRole("button", { name: "保存", exact: true });
  await second.getByLabel("絵文字").fill("🔔");
  await expect(page.getByRole("alert").first()).toContainText(
    "同じ絵文字が 2 回あります",
  );
  await expect(save).toBeDisabled();
  await second.getByLabel("絵文字").fill("<:ema:700000000000000001>");
  await second.getByRole("combobox", { name: "ロール" }).click();
  await page.getByRole("option", { name: "@古参" }).click();
  await expect(second.getByText("bot のロールより上にある")).toBeVisible();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `${width}px`,
    ).toBe(true);
  }
  await save.click();
  await expect(page.getByText("保存しました")).toBeVisible();
  const put = writes.find((w) => w.path === `/api/guilds/${guild}/automations`);
  expect(put?.body.automations).toEqual([
    {
      ...automationFixture,
      trigger: {
        type: "reaction_role",
        channel_id: "400000000000000001",
        message_id: "500000000000000001",
        roles: [
          { emoji: "🔔", role_id: "600000000000000003" },
          {
            emoji: "<:ema:700000000000000001>",
            role_id: "600000000000000002",
          },
        ],
        remove: true,
      },
      actions: [],
    },
  ]);

  // Back to a single reaction: the first pair becomes the action.
  await card.getByRole("combobox", { name: "きっかけ" }).click();
  await page.getByRole("option", { name: "リアクションを付けた" }).click();
  await expect(card.getByLabel("絵文字", { exact: true })).toHaveValue("🔔");
  await expect(card.getByRole("combobox", { name: "ロール" })).toHaveText(
    /@通知/,
  );
});

test("automations: each trigger shows its own fields, and one without a message takes no reaction", async ({
  page,
}) => {
  await mockApi(page);
  await page.goto("/g/100/automations");
  const card = page.getByRole("listitem", { name: "通知ロール" });
  const react = card.getByRole("button", { name: "リアクション", exact: true });
  const trigger = card.getByRole("combobox", { name: "きっかけ" });
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, field, hasMessage] of [
      ["メッセージに語句がある", "語句", true],
      ["通話に入った", "ボイスチャンネル", false],
      ["メンバーが参加した", null, false],
      ["リアクションを付けた", "チャンネル", true],
    ] as const) {
      await trigger.click();
      await page.getByRole("option", { name }).click();
      if (field)
        await expect(card.getByLabel(field, { exact: true })).toBeVisible();
      await expect(react).toBeEnabled({ enabled: hasMessage });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `${name} at ${width}px`,
      ).toBe(true);
    }
  }
  // A reaction added before the trigger was changed stops the save.
  await react.click();
  await trigger.click();
  await page.getByRole("option", { name: "メンバーが参加した" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "リアクションはできません",
  );
});

test("automations: without Manage Server they are shown and cannot be changed", async ({
  page,
}) => {
  await mockApi(page);
  await page.route("**/api/guilds/100/automations", (route) =>
    route.fulfill({
      json: { automations: [automationFixture], can_edit: false },
    }),
  );
  await page.goto("/g/100/automations");
  await expect(page.getByRole("alert")).toContainText("サーバー管理");
  await expect(
    page.getByRole("button", { name: "追加", exact: true }),
  ).toBeDisabled();
  const saved = page.getByRole("listitem", { name: "通知ロール" });
  await expect(saved.getByLabel("メッセージのリンク")).toBeDisabled();
  await expect(saved.getByRole("combobox", { name: "ロール" })).toBeDisabled();
});

test("links from the one-page layout and the old skills page lead to where the content now lives", async ({
  page,
}) => {
  await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [from, to, section] of [
    ["/g/100#mcp", "/g/100/tools#mcp", "mcp"],
    ["/g/100#triggers", "/g/100/tools#triggers", "triggers"],
    ["/g/100#context", "/g/100/context#context", "context"],
    ["/g/100#artifacts", "/g/100/artifacts#artifacts", "artifacts"],
    // Sections that stayed on the first page keep their anchors.
    ["/g/100#jev", "/g/100#jev", "jev"],
  ] as const) {
    await page.goto(from);
    await expect(page).toHaveURL(new RegExp(`${to}$`));
    await expect(page.locator(`#${section}`)).toBeInViewport();
  }
  // /skills used to ask for a server; it now opens the server last looked at.
  await page.goto("/g/200");
  await expect(
    page.getByRole("heading", { name: "開発コミュニティ", level: 1 }),
  ).toBeVisible();
  await page.goto("/skills");
  await expect(page).toHaveURL(/\/g\/200\/skills$/);
  await expect(
    page.getByRole("button", { name: "importable-skill", exact: true }),
  ).toBeVisible();
  await page.goto("/g/100/unknown");
  await expect(
    page.getByRole("heading", { name: "ページが見つからない" }),
  ).toBeVisible();
});

test("command palette reaches servers, pages and every listed setting from the keyboard", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100");
  await expect(
    page.getByRole("heading", { name: "/switch モデル", level: 2 }),
  ).toBeVisible();
  const opener = page.getByRole("button", {
    name: "検索・移動（コマンドパレット）",
  });
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const input = palette.getByRole("combobox");

  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  // A setting: lands on its page with the row marked and its control focused.
  await input.fill("exa");
  await expect(palette.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.locator('[data-row="a-exa"]')).toHaveClass(/is-target/);
  await expect(
    page.getByRole("combobox", { name: "exa", exact: true }),
  ).toBeFocused();

  // The arrow keys move through the candidates and wrap at the ends.
  await opener.click();
  const options = palette.getByRole("option");
  await input.fill("サーバー");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(palette.locator('[aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  // A server.
  await input.fill("開発");
  await expect(options).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/g\/200$/);
  await expect(
    page.getByRole("heading", { name: "開発コミュニティ", level: 1 }),
  ).toBeVisible();
  await expect(page.locator("#main-content")).toBeFocused();

  // Pages the account may not open are not offered (this account cannot see 利用料).
  await page.keyboard.press("Control+k");
  await input.fill("ユーザー");
  await expect(palette.getByRole("option", { name: /^ユーザー/ })).toHaveCount(
    1,
  );
  await input.fill("利用料");
  await expect(palette.getByRole("option")).toHaveCount(0);
  await expect(palette.getByText("一致するものがありません。")).toBeVisible();
  // Escape closes it and hands focus back to where it was; so does the shortcut.
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(page.locator("#main-content")).toBeFocused();
  await opener.click();
  await page.keyboard.press("Control+k");
  await expect(palette).toBeHidden();
  await expect(opener).toBeFocused();

  // Every setting the palette lists exists on the page it points to.
  // The shell, and with it the Ctrl+K listener, mounts only once /api/me has
  // answered, which can come after `goto` resolves on a slow runner (#198).
  // Hold that answer back so the page is reliably not ready when `goto` is.
  await page.route("**/api/me", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.fallback();
  });
  await page.goto("/g/100");
  // Wait for the page, as at the start of this test, before the first Ctrl+K.
  await expect(
    page.getByRole("heading", { name: "/switch モデル", level: 2 }),
  ).toBeVisible();
  for (const setting of GUILD_SETTINGS) {
    await page.keyboard.press("Control+k");
    await input.fill(setting.label);
    await palette
      .getByRole("option")
      .filter({ hasText: "›" })
      .filter({ hasText: setting.label })
      .first()
      .click();
    await expect(page).toHaveURL(
      new RegExp(`${guildPath("100", setting.page)}$`),
    );
    await expect(
      page.locator(`[data-row="${setting.row}"]`),
      setting.label,
    ).toBeVisible();
  }
  // And every app setting (#161) exists on 全体の設定.
  for (const setting of APP_SETTINGS) {
    await page.keyboard.press("Control+k");
    await input.fill(setting.label);
    await palette
      .getByRole("option")
      .filter({ hasText: "全体の設定" })
      .filter({ hasText: setting.label })
      .first()
      .click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(
      page.locator(`[data-row="${setting.row}"]`),
      setting.label,
    ).toBeVisible();
  }
});

test("the server switcher filters by name or ID and keeps the kind of page", async ({
  page,
}) => {
  await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100/tools");
  // The switcher sits beside the server's heading (#204). Its name says which
  // server it is on; the heading next to it shows the same name.
  const switcher = page.getByRole("button", { name: /^サーバーを切り替える/ });
  await expect(switcher).toHaveAccessibleName(
    "サーバーを切り替える（今は Design workspace）",
  );
  await switcher.click();
  const search = page.getByRole("combobox", { name: "サーバーを探す" });
  await expect(search).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(3);
  await search.fill("200");
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(
    page.getByRole("option", { name: "開発コミュニティ" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/g\/200\/tools$/);
  await expect(
    page.getByRole("heading", { name: "開発コミュニティ", level: 1 }),
  ).toBeVisible();
  await expect(switcher).toHaveAccessibleName(
    "サーバーを切り替える（今は 開発コミュニティ）",
  );
  await expect(switcher).toBeFocused();
  // Escape and a click elsewhere close it without moving.
  await switcher.click();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(switcher).toBeFocused();
  await switcher.click();
  await page.getByRole("heading", { name: "MCP", level: 2 }).click();
  await expect(search).toBeHidden();
  await expect(page).toHaveURL(/\/g\/200\/tools$/);

  // Narrow screens: the same button, under the heading; Escape gives the focus back to it.
  await page.setViewportSize({ width: 390, height: 844 });
  await switcher.click();
  await expect(search).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(switcher).toBeFocused();
  await expect(page).toHaveURL(/\/g\/200\/tools$/);
});

test("a save shows on the row and in the top bar, and a failed save rolls the control back", async ({
  page,
}) => {
  const writes = await mockApi(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100");
  const status = page.locator(".topbar").getByRole("status");
  const effort = page.getByRole("combobox", { name: "effort", exact: true });
  const mark = page.locator('[data-row="g-effort"] .row-mark');
  const strip = page.getByRole("region", { name: "実際の動作" });
  await expect(status).toHaveText("変更は自動保存されます");
  await expect(mark).toBeEmpty();

  await effort.click();
  await page.getByRole("option", { name: "high", exact: true }).click();
  await expect(status).toContainText("保存済み");
  // Only an upper bound is promised: nothing tells the dashboard when the bot picked it up.
  await expect(status).toContainText("bot への反映は最大 30 秒");
  await expect(mark).toHaveText("保存済み");
  // The saved mark, on the row and in the header, sends out one ring (.spark, #204).
  for (const spark of [
    mark.locator(".m.is-saved.spark"),
    status.locator(".save-glyph.spark"),
  ]) {
    await expect(spark).toHaveCount(1);
    expect(
      await spark.evaluate(
        (el) => getComputedStyle(el, "::after").animationIterationCount,
      ),
    ).toBe("1");
  }
  await expect(strip).toContainText("high");
  // Success is not a toast any more.
  await expect(page.locator(".toast")).toHaveCount(0);

  // Leaving a field without changing it writes nothing.
  await page
    .getByRole("navigation", { name: "メイン", exact: true })
    .getByRole("link", { name: "全体の設定" })
    .click();
  await expect(page).toHaveURL(/\/settings$/);
  const before = writes.length;
  await page.getByRole("textbox", { name: "MCP サーバー URL" }).focus();
  await page.keyboard.press("Tab");
  await page.getByRole("spinbutton", { name: "temperature" }).focus();
  await page.keyboard.press("Tab");
  await page.getByRole("combobox", { name: "voice-mode", exact: true }).click();
  await page.getByRole("option", { name: "s2s", exact: true }).click();
  await expect
    .poll(() => writes.slice(before).some((w) => w.body.voice_mode === "s2s"))
    .toBe(true);
  expect(
    writes
      .slice(before)
      .some((w) => "mcp_url" in w.body || "temperature" in w.body),
  ).toBe(false);

  // The API refuses the next change.
  await page.route("**/api/app-settings", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, json: { error: "書き込めませんでした" } })
      : route.fallback(),
  );
  const exa = page.getByRole("combobox", { name: "exa", exact: true });
  await expect(exa).toHaveText("auto");
  await exa.click();
  await page.getByRole("option", { name: "off", exact: true }).click();
  await expect(status).toHaveText("保存に失敗");
  await expect(exa).toHaveText("auto");
  await expect(page.locator('[data-row="a-exa"] .row-mark')).toHaveText(
    "保存に失敗",
  );
  await expect(page.locator(".toast.is-danger")).toContainText(
    "書き込めませんでした",
  );
});

test("a slow save for one server never lands on another server's page", async ({
  page,
}) => {
  await mockApi(page, true);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/guilds/100/settings", async (route) => {
    if (route.request().method() === "PATCH") await held;
    await route.fallback();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100");
  const status = page.locator(".topbar").getByRole("status");
  const effort = page.getByRole("combobox", { name: "effort", exact: true });
  await effort.click();
  await page.getByRole("option", { name: "low", exact: true }).click();
  await expect(status).toHaveText("保存中…");

  // Move to another server while the first one's save is still on its way.
  await page.getByRole("button", { name: /^サーバーを切り替える/ }).click();
  await page.getByRole("option", { name: "開発コミュニティ" }).click();
  await expect(
    page.getByRole("heading", { name: "開発コミュニティ", level: 1 }),
  ).toBeVisible();
  await expect(effort).toHaveText("max");
  await expect(status).toHaveText("変更は自動保存されます");

  const answered = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      response.url().endsWith("/api/guilds/100/settings"),
  );
  release();
  await answered;
  // Give the late answer every chance to be drawn before looking.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await expect(effort).toHaveText("max");
  await expect(status).toHaveText("変更は自動保存されます");
});

test("実際の動作 shows what a combination of settings does, not just what was saved", async ({
  page,
}) => {
  await mockApi(page);
  let custom: Record<string, unknown> = {};
  await page.route("**/api/guilds/100/settings", (route) =>
    route.fulfill({ json: { settings: { ...emptyGuild(), ...custom } } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const strip = page.getByRole("region", { name: "実際の動作" });
  const item = (label: string) =>
    strip.locator(".eff-item").filter({
      has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }),
    });
  const unused = (row: string) =>
    page.locator(`[data-row="${row}"]`).getByText("いまは使われません。");

  // Nothing interacts: the saved values are the ones in use.
  await page.goto("/g/100");
  await expect(item("モデル")).toContainText("GPT-6 Luna");
  await expect(item("effort")).toHaveText(/^effort\s*medium$/);
  await expect(item("サブエージェント")).toContainText("on");
  await expect(page.getByText("いまは使われません。")).toHaveCount(0);

  // Anthropic / Auto: Jev decides the model and effort, and subagents are off whatever was saved.
  custom = {
    selection: { provider: "anthropic", model: "auto", effort: "high" },
    effort: "high",
    ultra_mode: true,
    multi_agent: true,
  };
  await page.reload();
  await expect(item("モデル")).toContainText("Jev が会話ごとに選ぶ");
  await expect(item("effort")).toContainText("Jev が決める");
  await expect(item("effort")).toContainText("保存値 high は使われません。");
  await expect(item("サブエージェント")).toContainText("off");
  await expect(item("サブエージェント")).toContainText("保存値 multi");
  await expect(unused("g-effort")).toBeVisible();
  await expect(unused("g-mode")).toBeVisible();
  // The controls stay usable: the saved value applies again under another provider.
  await expect(
    page.getByRole("combobox", { name: "effort", exact: true }),
  ).toBeEnabled();

  // …and with Jev 判定 off, Auto falls back to one fixed model.
  custom = { ...custom, jev_enabled: false };
  await page.reload();
  await expect(item("モデル")).toContainText(modelName(AUTO_ROUTE_FALLBACK));
  await expect(item("effort")).toContainText(AUTO_ROUTE_FALLBACK.effort);
  await expect(page.locator('[data-row="g-jev"]')).toContainText(
    `毎回 ${modelName(AUTO_ROUTE_FALLBACK)} / ${AUTO_ROUTE_FALLBACK.effort} で応答します。`,
  );

  // Ultra runs at xhigh, max on a model without it, and keeps the saved effort
  // for later.
  custom = {
    effort: "low",
    selection: { provider: "deepseek", model: "DeepSeek V4", effort: "low" },
    ultra_mode: true,
  };
  await page.reload();
  await expect(item("effort")).toContainText("max");
  await expect(item("effort")).toContainText(
    "保存値 low は ultra を外すと使われます。",
  );
  await expect(unused("g-effort")).toBeVisible();

  // Multi does not run the Jev task loop even when it is saved as ON.
  custom = { ultra_mode: true, multi_agent: true, jev_task_enabled: true };
  await page.reload();
  await expect(item("Jev 行動選択")).toContainText("使わない");
  await expect(unused("g-jev-task")).toBeVisible();
  await expect(unused("g-effort")).toHaveCount(0);
});

// #204: the server list. One row a model, or a plain list; a tile says how the
// server runs with the values the list API saves beside the model.
test("the server list groups servers by model, shows how each runs, and remembers the view (#204)", async ({
  page,
}) => {
  await mockApi(page);
  const saved = { jev_enabled: true, icon: null };
  await page.route("**/api/guilds", (route) =>
    route.fulfill({
      json: {
        guilds: [
          {
            ...saved,
            id: "100",
            name: "Reading",
            preset: "claude-haiku-5-5",
            provider: "anthropic",
            effort: "high",
            subagent_mode: "multi",
            can_manage: true,
          },
          {
            ...saved,
            id: "200",
            name: "Lounge",
            preset: "claude-haiku-5-5",
            provider: "anthropic",
            effort: "low",
            subagent_mode: "off",
            can_manage: false,
          },
          {
            ...saved,
            id: "300",
            name: "Builders",
            preset: "gpt-6-luna",
            provider: "codex_plus",
            effort: "max",
            subagent_mode: "ultra",
            can_manage: true,
          },
          {
            ...saved,
            id: "400",
            name: "Fresh",
            preset: null,
            provider: null,
            effort: null,
            subagent_mode: "on",
            can_manage: true,
          },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator(".lead")).toHaveText(
    "4 件のサーバーを開けます。設定を変えられるのは 3 件で、残りは見るだけです。",
  );
  // One row a model: the row with the most servers first, the servers without a model last.
  const rows = page.locator(".board-row");
  const tiles = page.locator(".guild-card");
  const tile = (name: string) => tiles.filter({ hasText: name });
  const haiku = modelName({ provider: "anthropic", model: "claude-haiku-5-5" });
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAccessibleName(`${haiku}（Anthropic）`);
  await expect(rows.nth(0).getByRole("heading", { level: 2 })).toHaveText(
    haiku,
  );
  await expect(rows.nth(0).locator(".board-label")).toContainText("Anthropic");
  await expect(rows.nth(0).locator(".board-label")).toContainText("2 サーバー");
  await expect(rows.nth(0).locator(".guild-card")).toHaveCount(2);
  await expect(rows.nth(2)).toHaveAccessibleName(
    "モデルを選んでいないサーバー",
  );
  // A tile says how the server runs, as 実際の動作 on its own page does: an Anthropic
  // model runs without subagents whatever is saved, and Ultra raises the effort to xhigh.
  await expect(tile("Reading")).toContainText(
    "effort high ・ サブエージェント off",
  );
  await expect(tile("Builders")).toContainText(
    "effort xhigh ・ サブエージェント ultra",
  );
  await expect(tile("Fresh")).toContainText("モデルを選んでいません");
  // A server the user may only look at says so (#166).
  await expect(tile("Lounge")).toContainText("見るだけ");
  await expect(tile("Reading")).not.toContainText("見るだけ");
  await page.screenshot({
    path: "test-results/servers-board-1440.png",
    fullPage: true,
    animations: "disabled",
  });

  const scope = page.getByRole("group", { name: "表示するサーバー" });
  await scope.getByRole("button", { name: /^見るだけ/ }).click();
  await expect(tiles).toHaveText([/Lounge/]);
  await expect(rows).toHaveCount(1);
  await scope.getByRole("button", { name: /^管理できる/ }).click();
  await expect(tiles).toHaveCount(3);
  const search = page.getByRole("searchbox", { name: "サーバーを絞り込み" });
  await search.fill("300");
  await expect(tiles).toHaveText([/Builders/]);
  await search.fill("no such server");
  await expect(page.getByText("一致するサーバーがない")).toBeVisible();
  await search.fill("");
  await scope.getByRole("button", { name: /^すべて/ }).click();
  await expect(tiles).toHaveCount(4);

  // The plain list names the model on each tile, and the choice of view is kept.
  const view = page.getByRole("group", { name: "並べ方" });
  await view.getByRole("button", { name: "一覧" }).click();
  await expect(rows).toHaveCount(0);
  await expect(page.locator(".guild-grid .guild-card")).toHaveCount(4);
  await expect(tile("Reading")).toContainText(haiku);
  await expect(tile("Reading")).toContainText(
    "effort high ・ サブエージェント off",
  );
  await page.reload();
  await expect(view.getByRole("button", { name: "一覧" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".guild-grid .guild-card")).toHaveCount(4);

  // Both views fit narrow screens.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const name of ["モデル別", "一覧"]) {
      await view.getByRole("button", { name }).click();
      await expect(tiles).toHaveCount(4);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `${name} at ${width}px`,
      ).toBe(true);
    }
  }
  await view.getByRole("button", { name: "モデル別" }).click();
  await page.screenshot({
    path: "test-results/servers-board-320.png",
    fullPage: true,
    animations: "disabled",
  });
});

test("overlays stay inside narrow screens", async ({ page }) => {
  await mockApi(page);
  // scrollWidth only sees the document; fixed overlays have to be measured themselves.
  const fits = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    const width = page.viewportSize()!.width;
    expect(box, selector).not.toBeNull();
    expect(box!.x, selector).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, selector).toBeLessThanOrEqual(width);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      selector,
    ).toBe(true);
  };
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/g/100");
    await expect(
      page.getByRole("heading", { name: "/switch モデル", level: 2 }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "検索・移動（コマンドパレット）" })
      .click();
    await fits(".palette");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "モデルを変更" }).click();
    await fits(".modal");
    await page.keyboard.press("Escape");
    await page.getByRole("combobox", { name: "effort", exact: true }).click();
    await fits(".select-menu");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "アカウントメニュー" }).click();
    await fits(".pop");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /^サーバーを切り替える/ }).click();
    await fits(".switcher .pop");
  }
});

test("long names and URLs wrap or scroll inside their own frame", async ({
  page,
}) => {
  await mockApi(page);
  const word = `VeryLongNameWithoutAnySpacesAtAll_${"0123456789_abcdefghijklmnopqrstuvwxyz_".repeat(3)}`;
  await page.route("**/api/guilds", (route) =>
    route.fulfill({
      json: {
        guilds: [
          {
            id: "100",
            name: `とても長い名前のサーバー${word}`,
            icon: null,
            preset: `model-${word}`,
          },
        ],
      },
    }),
  );
  await page.route("**/api/artifacts", (route) =>
    route.fulfill({
      json: {
        sites: [
          {
            token: "long",
            guild_id: "100",
            channel_id: "100",
            url: `https://example.com/published/${"very-long-path-segment/".repeat(8)}index.html`,
            source_path: `${"dir/".repeat(20)}report.html`,
            created_at_unix: 1788652800,
            updated_at_unix: null,
            expires_at_unix: 1791244800,
            retention: "month",
            bytes: 1024,
            file_count: 1,
            permanent: false,
            pending: "unpermanent",
          },
        ],
      },
    }),
  );
  await page.route("**/api/users", (route) =>
    route.fulfill({
      json: {
        users: [
          {
            discord_id: "123456789012345678901234567890",
            username: `member-${word}`,
            role: "user",
          },
        ],
        assignable: ["user", "premium"],
      },
    }),
  );
  // 768px is the widest layout where tables are still tables: a column pushed past the
  // frame has to scroll inside it, including its screen-reader-only header text.
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/", "/g/100", "/artifacts", "/users"]) {
      await page.goto(path);
      await expect(page.locator("h1")).toBeVisible();
      await expect(page.locator(".skeleton")).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
        `${path} at ${width}px`,
      ).toBeLessThanOrEqual(0);
    }
  }
});

test("nothing on the login page keeps moving (#204)", async ({ page }) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 401, json: { error: "Unauthorized" } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login");
  await expect(
    page.getByRole("link", { name: "Discord でログイン" }),
  ).toBeVisible();
  const looping = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("*")]
        .filter((el) =>
          getComputedStyle(el).animationIterationCount.includes("infinite"),
        )
        .map((el) => el.getAttribute("class")),
    );
  expect(await looping()).toEqual([]);
  // The card's entrance plays once, and not at all when the OS asks for less.
  const seconds = () =>
    page
      .locator(".login-card")
      .evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
  expect(await seconds()).toBeCloseTo(0.38);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await seconds()).toBeLessThan(0.001);
  expect(await looping()).toEqual([]);
});

test("motion plays once, and not at all when the OS asks for less", async ({
  page,
}) => {
  await mockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100");
  const block = page.getByRole("region", { name: "実際の動作" });
  await expect(block).toBeVisible();
  const seconds = () =>
    block.evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
  expect(await seconds()).toBeCloseTo(0.38);
  // Nothing on a loaded page keeps moving by itself.
  const looping = await page.evaluate(
    () =>
      [...document.querySelectorAll("*")].flatMap((el) =>
        [null, "::before", "::after"].filter(
          (pseudo) =>
            getComputedStyle(el, pseudo).animationIterationCount === "infinite",
        ),
      ).length,
  );
  expect(looping).toBe(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await seconds()).toBeLessThan(0.001);
});

// A variable no rule defines makes its whole declaration invalid: a border or a
// padding disappears without an error. That is how styles written for another
// set of tokens break when the two are merged.
test("every custom property the stylesheets read is defined (#204)", async ({
  page,
}) => {
  await mockApi(page);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "サーバー", level: 1 }),
  ).toBeVisible();
  const missing = await page.evaluate(() => {
    const css = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .map((rule) => rule.cssText)
      .join("\n");
    const defined = new Set(
      [...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]),
    );
    // Without a fallback only. Radix sets its own on the element it positions.
    return [
      ...new Set([...css.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]!)),
    ].filter((name) => !defined.has(name) && !name.startsWith("--radix-"));
  });
  expect(missing).toEqual([]);
});

test("the typeface is served by the app itself, and IDs use the device's monospace (#204)", async ({
  page,
  baseURL,
}) => {
  const hosts = new Set<string>();
  page.on("request", (request) => hosts.add(new URL(request.url()).host));
  await mockApi(page);
  await page.goto("/g/100");
  await expect(
    page.getByRole("heading", { name: "/switch モデル", level: 2 }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() =>
    [...document.fonts]
      .filter((face) => face.status === "loaded")
      .map((face) => face.family.replace(/"/g, "")),
  );
  // Inter is the one face the app ships; the faces it replaced are gone.
  expect(loaded).toEqual(["Inter Variable"]);
  expect(
    await page.locator("h1").evaluate((el) => getComputedStyle(el).fontFamily),
  ).toMatch(/^"?Inter Variable/);
  // IDs, values and code are set in the device's monospace face, which is not shipped.
  expect(
    await page
      .locator(".page-head .sub .mono")
      .evaluate((el) => getComputedStyle(el).fontFamily),
  ).toMatch(/^ui-monospace/);
  // No font host, no CDN: every request went to the dashboard's own origin.
  expect([...hosts]).toEqual([new URL(baseURL!).host]);
});

/* ============================================================
   Anthropic Workspace (#76). The models Anthropic has, run in a
   session in Anthropic's cloud. Of the subagent modes only Ultra on
   Haiku 5.5 applies there; any other stored mode is kept and shown
   as not in use.
   ============================================================ */

const workspacePresets = [
  {
    id: "anthropic-workspace-haiku-5-5",
    provider: "anthropic_workspace",
    model: "claude-haiku-5-5",
    label: "Anthropic Workspace / Claude Haiku 5.5",
  },
  {
    id: "anthropic-workspace-sonnet-5-5",
    provider: "anthropic_workspace",
    model: "claude-sonnet-5-5",
    label: "Anthropic Workspace / Claude Sonnet 5.5",
  },
];
const onWorkspace = (model: string) => ({
  selection: { provider: "anthropic_workspace", model, effort: "high" },
  effort: "high",
});

/** A settings endpoint that applies `preset` the way the API does, so that a pick moves the selection. */
async function mockSettings(
  page: Page,
  path: string,
  initial: object,
  presets = catalog.presets,
) {
  let settings: Record<string, unknown> = { ...initial };
  const writes: Record<string, unknown>[] = [];
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() === "PATCH") {
      const { preset, ...rest } = route.request().postDataJSON() as Record<
        string,
        unknown
      >;
      writes.push({ preset, ...rest });
      settings = { ...settings, ...rest };
      const picked = presets.find((p) => p.id === preset);
      if (picked)
        settings.selection = {
          provider: picked.provider,
          model: picked.model,
          effort: "max",
        };
      if (preset === "reset") settings.selection = null;
    }
    await route.fulfill({ json: { settings } });
  });
  return writes;
}

test("Anthropic Workspace: Haiku with Ultra runs as ultra; other models and modes are marked as not used", async ({
  page,
}) => {
  await mockApi(page);
  await page.route("**/api/catalog", (route) =>
    route.fulfill({
      json: { ...catalog, presets: [...catalog.presets, ...workspacePresets] },
    }),
  );
  let custom: Record<string, unknown> = {};
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/guilds/100/settings", (route) => {
    if (route.request().method() === "PATCH")
      writes.push(route.request().postDataJSON());
    return route.fulfill({
      json: { settings: { ...emptyGuild(), ...custom } },
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const strip = page.getByRole("region", { name: "実際の動作" });
  const item = (label: string) =>
    strip.locator(".eff-item").filter({
      has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }),
    });
  const unused = (row: string) =>
    page.locator(`[data-row="${row}"]`).getByText("いまは使われません。");
  const mode = page.getByRole("radiogroup", {
    name: "サブエージェント",
    exact: true,
  });
  const model = page.locator('[data-row="g-preset"]');

  // Haiku 5.5 with a saved Ultra: Ultra is what runs, and at the saved effort.
  custom = {
    ...onWorkspace("claude-haiku-5-5"),
    ...subagentModePatch("ultra"),
  };
  await page.goto("/g/100");
  await expect(item("モデル")).toContainText("Claude Haiku 5.5");
  await expect(item("モデル")).toContainText("Anthropic Workspace");
  await expect(item("サブエージェント")).toHaveText(
    /^サブエージェント\s*ultra/,
  );
  await expect(item("サブエージェント")).toContainText(
    "Managed Agents の dynamic workflows",
  );
  await expect(item("effort")).toHaveText(/^effort\s*high$/);
  await expect(page.getByText("いまは使われません。")).toHaveCount(0);
  // The model row says where the work happens.
  await expect(model.locator(".model-card")).toContainText(
    "Anthropic Workspace",
  );
  await expect(model.locator(".badge")).toHaveCount(0);
  await expect(model).toContainText(
    "作業領域（ファイルとコマンドの実行環境）は Anthropic のクラウドにあり、チャンネルごとに別です。",
  );
  // The Ultra card describes what Ultra is here, not Hibana's Ultracode.
  await expect(mode.getByRole("radio", { checked: true })).toHaveText(/^ultra/);
  await expect(mode.getByRole("radio", { checked: true })).toContainText(
    "Managed Agents の dynamic workflows",
  );
  await expect(mode).not.toContainText("xhigh");

  // Another model keeps the saved Ultra and runs without delegation. Nothing is forced to xhigh.
  custom = {
    ...onWorkspace("claude-sonnet-5-5"),
    ...subagentModePatch("ultra"),
  };
  await page.reload();
  await expect(item("サブエージェント")).toHaveText(/^サブエージェント\s*off/);
  await expect(item("サブエージェント")).toContainText(
    "保存値 ultra は他のモデルに切り替えると使われます。",
  );
  await expect(unused("g-mode")).toBeVisible();
  await expect(page.locator('[data-row="g-mode"]')).toContainText(
    "ultra は Claude Haiku 5.5 のときだけです。",
  );
  await expect(mode.getByRole("radio", { checked: true })).toHaveText(/^ultra/);
  await expect(item("effort")).toHaveText(/^effort\s*high$/);
  await expect(unused("g-effort")).toHaveCount(0);

  // On Haiku, a saved on or multi is not Ultra either. The Jev task loop is not run in a Workspace session.
  for (const saved of ["on", "multi"] as const) {
    custom = {
      ...onWorkspace("claude-haiku-5-5"),
      ...subagentModePatch(saved),
      jev_task_enabled: true,
    };
    await page.reload();
    await expect(item("サブエージェント")).toHaveText(
      /^サブエージェント\s*off/,
    );
    await expect(item("サブエージェント")).toContainText(
      `保存値 ${saved} は他のモデルに切り替えると使われます。`,
    );
    await expect(unused("g-mode")).toBeVisible();
    await expect(item("Jev 行動選択")).toContainText(
      "Anthropic Workspace では使いません。",
    );
    await expect(unused("g-jev-task")).toBeVisible();
    await expect(unused("g-effort")).toHaveCount(0);
  }
  // The cards stay usable: the saved mode applies again under another model.
  await expect(mode.getByRole("radio")).toHaveCount(4);
  for (const card of await mode.getByRole("radio").all())
    await expect(card).toBeEnabled();
  await mode.getByRole("radio", { name: /^ultra/ }).click();
  await expect
    .poll(() => writes.at(-1))
    .toMatchObject(subagentModePatch("ultra"));

  // A plain off is what runs, so nothing is marked. The long notes fit a narrow screen.
  custom = { ...onWorkspace("claude-sonnet-5-5"), ...subagentModePatch("off") };
  await page.reload();
  await expect(item("サブエージェント")).toHaveText(/^サブエージェント\s*off$/);
  await expect(page.getByText("いまは使われません。")).toHaveCount(0);
  custom = {
    ...onWorkspace("claude-sonnet-5-5"),
    ...subagentModePatch("multi"),
    jev_task_enabled: true,
  };
  await page.setViewportSize({ width: 390, height: 900 });
  await page.reload();
  await expect(unused("g-mode")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  // マイ設定 cannot tell the server's model, so it marks nothing. With a
  // Workspace model as the personal one, the section says the rule instead.
  await mockSettings(page, "/api/me/settings", {
    ...emptyUserOverride(),
    ...onWorkspace("claude-sonnet-5-5"),
    ...subagentModePatch("ultra"),
  });
  await page.goto("/me");
  await expect(page.locator("#agents .sec-desc")).toContainText(
    "Anthropic Workspace で効くのは off と ultra で、ultra は Claude Haiku 5.5 のときだけです。",
  );
  await expect(page.locator('[data-row="me-preset"]')).toContainText(
    "チャンネルごとに別です。",
  );
  await expect(mode.getByRole("radio", { checked: true })).toContainText(
    "Managed Agents の dynamic workflows",
  );
  await expect(page.locator('[data-row="me-effort"]')).not.toContainText(
    "xhigh",
  );
  await expect(page.getByText("いまは使われません。")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("an Anthropic Workspace preset is offered as the main model, never as a subagent's fixed model", async ({
  page,
}) => {
  await mockApi(page);
  // First in the catalog, so a picker that took the first preset there would take a Workspace one.
  const presets = [...workspacePresets, ...catalog.presets];
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: { ...catalog, presets } }),
  );
  const writes = await mockSettings(
    page,
    "/api/guilds/100/settings",
    {
      ...emptyGuild(),
      ...onWorkspace("claude-haiku-5-5"),
      ...subagentModePatch("on"),
    },
    presets,
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100");
  const rows = page.getByRole("dialog").locator(".picker-row");

  // The main model: the Workspace presets are listed with the others, under their own provider.
  await page.getByRole("button", { name: "モデルを変更" }).click();
  const dialog = page.getByRole("dialog", { name: "モデルを選ぶ" });
  await expect(rows).toHaveCount(5);
  const filters = dialog
    .getByRole("group", { name: "プロバイダで絞り込み" })
    .getByRole("button");
  await expect(filters.first()).toHaveText(/^すべて\s*5$/);
  await expect(filters.filter({ hasText: "Anthropic Workspace" })).toHaveText(
    /^Anthropic Workspace\s*2$/,
  );
  const haiku = rows.filter({ hasText: "anthropic-workspace-haiku-5-5" });
  await expect(haiku).toHaveAttribute("aria-pressed", "true");
  await expect(haiku.locator(".p-model")).toHaveText("Claude Haiku 5.5");
  await expect(haiku.locator(".p-prov")).toHaveText("Anthropic Workspace");
  await rows.filter({ hasText: "anthropic-workspace-sonnet-5-5" }).click();
  await expect
    .poll(() => writes.at(-1)?.preset)
    .toBe("anthropic-workspace-sonnet-5-5");
  await expect(page.locator('[data-row="g-preset"] .model-card')).toContainText(
    "Claude Sonnet 5.5",
  );

  // A subagent Hibana runs itself cannot be on one (the API refuses it): a new
  // 固定 starts on the first preset that can be, and its picker lists only those.
  await page
    .getByRole("combobox", { name: "サブエージェントのモデル選択方式" })
    .click();
  await page
    .getByRole("option", { name: "固定（指定したモデル）", exact: true })
    .click();
  await expect
    .poll(() => writes.at(-1)?.subagent_model)
    .toEqual({ mode: "fixed", preset: "deepseek" });
  await page.getByRole("button", { name: /^固定モデル:/ }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "Anthropic Workspace" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "DeepSeek V4" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("the server list and the model list tell Anthropic Workspace from Anthropic", async ({
  page,
}) => {
  await mockApi(page);
  // As in the real catalog: both providers carry a model of the same name, and
  // the Workspace presets start out unpublished.
  const direct = {
    id: "anthropic-haiku-5-5",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    label: "Anthropic / Claude Haiku 5.5",
  };
  const presets = [
    ...catalog.presets,
    direct,
    ...workspacePresets.map((p) => ({ ...p, published: false })),
  ];
  await page.route("**/api/catalog", (route) =>
    route.fulfill({ json: { ...catalog, presets } }),
  );
  await page.route("**/api/guilds", (route) =>
    route.fulfill({
      json: {
        guilds: [
          {
            id: "100",
            name: "Cloud",
            icon: null,
            preset: "claude-haiku-5-5",
            provider: "anthropic_workspace",
          },
          {
            id: "200",
            name: "Direct",
            icon: null,
            preset: "claude-haiku-5-5",
            provider: "anthropic",
          },
          // An API from before #76 names no provider: the catalog decides, where only one provider has the model.
          { id: "300", name: "Older", icon: null, preset: "DeepSeek V4" },
          {
            id: "400",
            name: "Unnamed",
            icon: null,
            preset: "claude-haiku-5-5",
          },
        ],
      },
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const shapes = (name: string) =>
    page
      .locator(".guild-card")
      .filter({ hasText: name })
      .locator(".mono-tile svg")
      .evaluate((svg) =>
        [...svg.querySelectorAll("rect, circle, path")]
          .map((el) => el.tagName)
          .join(" "),
      );
  await expect(page.locator(".guild-card")).toHaveCount(4);
  // Workspace is the asterisk in a rounded frame, Anthropic the asterisk in a ring.
  expect(await shapes("Cloud")).toBe("rect path");
  expect(await shapes("Direct")).toBe("circle path");
  // DeepSeek's mark from the catalog, and the plain hexagon when the name alone cannot tell.
  await expect(
    page
      .locator(".guild-card")
      .filter({ hasText: "Older" })
      .locator('.mono-tile path[fill="currentColor"]'),
  ).toHaveCount(1);
  await expect(
    page
      .locator(".guild-card")
      .filter({ hasText: "Unnamed" })
      .locator('.mono-tile path[stroke="currentColor"]'),
  ).toHaveCount(1);
  expect(await shapes("Unnamed")).toBe("path");

  await page.goto("/models");
  await expect(page.locator(".lead")).toContainText(
    "Anthropic Workspace のプリセットは最初は非公開です。",
  );
  await expect(page.locator(".counts")).toContainText("非公開 2 / 6");
  const row = page.locator("tbody tr").filter({
    has: page.getByRole("cell", {
      name: "anthropic-workspace-haiku-5-5",
      exact: true,
    }),
  });
  await expect(row.locator(".cell-title")).toHaveText("Claude Haiku 5.5");
  await expect(row.locator(".cell-sub")).toHaveText(
    "Anthropic Workspace · claude-haiku-5-5",
  );
  await expect(row.locator(".badge")).toHaveCount(0);
  await expect(
    row.getByRole("button", { name: "非公開", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("Text Generation Model picks the Anthropic API model and effort of recording summaries (#118)", async ({
  page,
}) => {
  const writes = await mockApi(page);
  const anthropic = (id: string, model: string, label: string) => ({
    id,
    provider: "anthropic",
    model,
    label,
    min_role: "premium",
  });
  await page.route("**/api/catalog", (route) =>
    route.fulfill({
      json: {
        ...catalog,
        // As the API sends them, strongest first: the admin may pick Premium presets.
        roles: ["admin", "premium", "user"],
        presets: [
          ...catalog.presets,
          anthropic("anthropic-auto", "auto", "Anthropic / Auto (Jev)"),
          anthropic(
            "anthropic-haiku-5-5",
            "claude-haiku-5-5",
            "Anthropic / Claude Haiku 5.5",
          ),
          anthropic(
            "anthropic-sonnet-5-5",
            "claude-sonnet-5-5",
            "Anthropic / Claude Sonnet 5.5",
          ),
          {
            id: "anthropic-workspace-haiku-5-5",
            provider: "anthropic_workspace",
            model: "claude-haiku-5-5",
            label: "Anthropic Workspace / Claude Haiku 5.5",
          },
        ],
      },
    }),
  );
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/g/100/tools");
    const model = page.getByRole("combobox", {
      name: "Text Generation Model",
      exact: true,
    });
    // The server's value; Haiku 5.5 medium until one is saved.
    await expect(model).toHaveText("Anthropic / Claude Haiku 5.5");
    await model.click();
    // Only Anthropic API models: not Auto, not Workspace, not other providers.
    await expect(page.getByRole("option")).toHaveText([
      "Anthropic / Claude Haiku 5.5",
      "Anthropic / Claude Sonnet 5.5",
    ]);
    await page
      .getByRole("option", { name: "Anthropic / Claude Sonnet 5.5" })
      .click();
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            JSON.stringify(w.body.text_model) ===
            JSON.stringify({
              preset: "anthropic-sonnet-5-5",
              effort: "medium",
            }),
        ),
      )
      .toBe(true);
    const effort = page.getByRole("combobox", {
      name: "Text Generation Model の effort",
    });
    await effort.click();
    await page.getByRole("option", { name: "high", exact: true }).click();
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            JSON.stringify(w.body.text_model) ===
            JSON.stringify({ preset: "anthropic-sonnet-5-5", effort: "high" }),
        ),
      )
      .toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/text-model-${width}.png`,
      animations: "disabled",
    });
    writes.length = 0;
  }
});

for (const staff of [true, false])
  test(`Text Generation Model hidden since it was picked: shown as not used, and an effort change stores the default model (#118): ${staff ? "staff" : "others"}`, async ({
    page,
  }) => {
    const writes = await mockApi(page);
    await page.route("**/api/catalog", (route) =>
      route.fulfill({
        json: {
          ...catalog,
          roles: ["admin", "premium", "user"],
          presets: [
            ...catalog.presets,
            {
              id: "anthropic-haiku-5-5",
              provider: "anthropic",
              model: "claude-haiku-5-5",
              label: "Anthropic / Claude Haiku 5.5",
              min_role: "premium",
            },
            // The API sends hidden presets to staff only.
            ...(staff
              ? [
                  {
                    id: "anthropic-opus-5-6",
                    provider: "anthropic",
                    model: "claude-opus-5-6",
                    label: "Anthropic / Claude Opus 5.6",
                    min_role: "premium",
                    published: false,
                  },
                ]
              : []),
          ],
        },
      }),
    );
    await page.route("**/api/guilds/100/settings", (route) => {
      const request = route.request();
      const body =
        request.method() === "PATCH" ? request.postDataJSON() : undefined;
      if (body) writes.push({ path: "/api/guilds/100/settings", body });
      return route.fulfill({
        json: {
          settings: {
            ...emptyGuild(),
            text_model: { preset: "anthropic-opus-5-6", effort: "high" },
            ...body,
          },
        },
      });
    });
    await page.goto("/g/100/tools");
    await expect(
      page.getByRole("combobox", {
        name: "Text Generation Model",
        exact: true,
      }),
    ).toHaveText(
      staff
        ? "Anthropic / Claude Opus 5.6（非公開。既定で動きます）"
        : "Anthropic / Claude Haiku 5.5",
    );
    const effort = page.getByRole("combobox", {
      name: "Text Generation Model の effort",
    });
    await effort.click();
    await page.getByRole("option", { name: "low", exact: true }).click();
    await expect
      .poll(() =>
        writes.some(
          (w) =>
            JSON.stringify(w.body.text_model) ===
            JSON.stringify({ preset: "anthropic-haiku-5-5", effort: "low" }),
        ),
      )
      .toBe(true);
  });

// #166: members open a server's pages and only look. Every control that
// changes something is disabled, reading stays possible, and nothing is sent.
test("a member who does not manage the server sees its pages read-only", async ({
  page,
}) => {
  const writes = await mockApi(page, false, false);
  await page.setViewportSize({ width: 1440, height: 900 });
  const note = page.getByText("変更できるのは、Discord の「サーバー管理」");

  await page.goto("/g/100");
  await expect(note).toBeVisible();
  await expect(
    page.getByRole("button", { name: "モデルを変更" }),
  ).toBeDisabled();
  // The effective values are still shown.
  await expect(page.getByText("実際の動作")).toBeVisible();

  await page.goto("/g/100/tools");
  await expect(note).toBeVisible();
  for (const button of await page
    .getByRole("group", { name: "thread-only", exact: true })
    .getByRole("button")
    .all())
    await expect(button).toBeDisabled();

  await page.goto("/g/100/context");
  await expect(
    page.getByRole("combobox", { name: "プリセット", exact: true }),
  ).toBeDisabled();

  await page.goto("/g/100/skills");
  await expect(note).toBeVisible();
  for (const name of ["作成", "インポート"])
    await expect(
      page.getByRole("button", { name, exact: true }),
    ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "code-review を削除" }),
  ).toBeDisabled();
  // Looking and downloading change nothing.
  await expect(
    page.getByRole("button", { name: "code-review をダウンロード" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "code-review", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "閉じる", exact: true }).click();

  await page.goto("/g/100/artifacts");
  await expect(note).toBeVisible();
  for (const name of ["1ヶ月", "永久化"])
    await expect(
      page.getByRole("button", { name, exact: true }),
    ).toBeDisabled();
  await expect(
    page.getByRole("link", { name: /research-report/ }),
  ).toBeVisible();

  // The all-artifacts page goes by the server list.
  await page.goto("/artifacts");
  await expect(
    page.getByRole("button", { name: "永久化", exact: true }),
  ).toBeDisabled();
  expect(writes).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`trigger channels: several are picked without closing the menu, and persist: ${width}px`, async ({
    page,
  }) => {
    const writes = await mockApi(page, true);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/g/100/tools");
    const row = page.locator('[data-row="g-trigger-channels"]');
    const chips = row.getByRole("list", { name: "選んだチャンネル" });
    await expect(row.getByText("選んだチャンネルはありません。")).toBeVisible();

    await row.getByRole("button", { name: "チャンネルを選ぶ" }).click();
    const item = (name: string) =>
      page.getByRole("menuitemcheckbox", { name, exact: true });
    await item("#general").click();
    await item("雑談 / #night-owls").click();
    await item("#質問").click();
    await expect(item("#general")).toBeChecked();
    await expect(item("#質問")).toBeChecked();
    await item("雑談 / #night-owls").click();
    await expect(item("雑談 / #night-owls")).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(chips.getByRole("listitem")).toHaveText(["#general", "#質問"]);
    await expect
      .poll(() => writes.at(-1)?.body)
      .toEqual({
        trigger_channels: ["400000000000000001", "400000000000000003"],
      });

    await page.reload();
    await expect(chips.getByRole("listitem")).toHaveText(["#general", "#質問"]);
    await chips.getByRole("button", { name: "#general を外す" }).click();
    await expect(chips.getByRole("listitem")).toHaveText(["#質問"]);
    await expect
      .poll(() => writes.at(-1)?.body)
      .toEqual({ trigger_channels: ["400000000000000003"] });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
}

test("those who manage the server get the same pages enabled", async ({
  page,
}) => {
  const writes = await mockApi(page, false, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/g/100/tools");
  await expect(
    page.getByText("変更できるのは、Discord の「サーバー管理」"),
  ).toBeHidden();
  await page
    .getByRole("group", { name: "thread-only", exact: true })
    .getByRole("button", { name: "ON", exact: true })
    .click();
  await expect
    .poll(() => writes.map((w) => w.body))
    .toContainEqual({ thread_only: true });
  await page.goto("/artifacts");
  await expect(
    page.getByRole("button", { name: "永久化", exact: true }),
  ).toBeEnabled();
});

test("a persona preset saves when picked, and a custom one when its text is saved", async ({
  page,
}) => {
  const writes = await mockApi(page, true);
  const preset = page.getByRole("combobox", { name: "プリセット" });
  const text = page.getByRole("textbox", { name: "カスタムの文章" });
  const save = page.getByRole("button", { name: "保存", exact: true });
  const pick = async (name: string) => {
    await preset.click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(preset).toContainText(name);
  };
  const sent = () =>
    writes.filter((w) => w.path.endsWith("/settings")).map((w) => w.body);

  await page.goto("/g/100/context");
  await expect(preset).toContainText("デフォルト（桜羽エマ）");
  await expect(text).toHaveCount(0);
  await expect(page.getByText("persona override")).toHaveCount(0);

  await pick("橘シェリー");
  await expect.poll(sent).toEqual([{ persona: "sherry" }]);
  await expect(text).toHaveCount(0);
  const icon = page.locator(".persona-pick img");
  await expect
    .poll(() => icon.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(512);

  // Opening the box saves nothing, and an empty text cannot be saved.
  await pick("カスタム");
  await expect(icon).toHaveCount(0);
  await expect(save).toBeDisabled();
  await text.fill("あなたは秋です。");
  await save.click();
  await expect
    .poll(sent)
    .toEqual([
      { persona: "sherry" },
      { persona: "custom", context_text: "あなたは秋です。" },
    ]);
  await expect(save).toBeDisabled();

  // The text is still there after a preset and a reload.
  await pick("二階堂ヒロ");
  await expect.poll(() => sent().length).toBe(3);
  await page.reload();
  await expect(preset).toContainText("二階堂ヒロ");
  await pick("カスタム");
  await expect(text).toHaveValue("あなたは秋です。");

  // A personal setting has the server's persona to go back to.
  await page.goto("/me");
  await expect(preset).toContainText("デフォルト（サーバーに従う）");
  await pick("桜羽エマ");
  await expect.poll(() => sent().at(-1)).toEqual({ persona: "default" });
  await pick("デフォルト（サーバーに従う）");
  await expect.poll(() => sent().at(-1)).toEqual({ persona: null });
});
