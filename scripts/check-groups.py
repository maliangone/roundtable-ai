"""Run after bun run build, pip install playwright and playwright install chromium.
Optional CHROMIUM_PATH points to a system Chromium. All requests are intercepted.
"""
import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

dist = Path(__file__).resolve().parents[1] / "dist"
providers = [
    dict(id=name, name=name, protocol="codex-cli", enabled=True, models=[name],
         defaultModel=name, kind="subscription", extra={})
    for name in ("Alpha", "Beta", "Gamma")
]
group = dict(id="team", name="Team", quick=True, scoring=False, host=True,
             anonymousMode=True, maxRounds=3, searchMode="auto", workerId="off",
             maskIdentities=False, participants=[dict(model=n, providerId=n) for n in ("Beta", "Alpha")])
book = dict(groups=[group], defaults=[dict(projectId="", groupId="team")], revision=1)
fixtures = dict(groups=book, providers=dict(providers=providers), projects=dict(projects=[]),
                settings=dict(settings={"search": {"backend": "ddg"}}), presets=dict(presets=[]), debates=dict(debates=[]),
                discovery=dict(subscriptions=[], magpie=dict(detected=False)))
submitted = []


def respond(route):
    path = urlparse(route.request.url).path
    if path == "/api/debates/recent/export":
        return route.fulfill(body="# recent", headers={"Content-Disposition": "attachment; filename=recent.md"})
    if path == "/api/debates/past":
        records = fixtures["debates"]["debates"]
        item = next(d for d in records if d["id"] == "past")
        if route.request.method == "PATCH":
            item.update(route.request.post_data_json)
            records.sort(key=lambda d: not d["pinned"])
        elif route.request.method == "DELETE":
            records.remove(item)
        else:
            return route.fulfill(json=dict(debate=item, running=False))
        return route.fulfill(json={"ok": True})
    if path == "/api/groups" and route.request.method == "PUT":
        book.update(route.request.post_data_json)
    if path == "/api/settings" and route.request.method == "PUT":
        fixtures["settings"]["settings"].update(route.request.post_data_json)
    if path == "/api/debates" and route.request.method == "POST":
        submitted.append(route.request.post_data_json)
        return route.fulfill(status=400, json={"error": "Stop before model invocation"})
    if path.startswith("/api/"):
        return route.fulfill(json=fixtures.get(path[5:], {}))
    asset = (dist / (path.lstrip("/") or "index.html")).resolve()
    if asset.is_relative_to(dist) and asset.is_file():
        return route.fulfill(path=asset)
    return route.abort()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
    page = browser.new_page(viewport={"width": 390, "height": 844}, locale="zh-CN")
    page.route("**/*", respond)
    page.add_init_script("""{
      const fetch = window.fetch.bind(window);
      const gate = new Promise(resolve => window.releaseGroups = resolve);
      window.fetch = async (url, opts) => {
        if (url === '/api/groups') await gate;
        return fetch(url, opts);
      };
    }""")
    page.goto("http://localhost/")
    topic = page.get_by_label("讨论议题")
    chip = page.get_by_role("button", name="@Team")
    # A late default must not switch a manually selected mode.
    page.get_by_text("辩论", exact=True).click()
    page.evaluate("releaseGroups()")
    expect(chip).to_be_visible()
    expect(page.get_by_text("开始辩论", exact=True)).to_be_enabled()
    page.reload()
    page.evaluate("releaseGroups()")
    expect(chip).to_have_attribute("aria-pressed", "true")
    for action in ("补充背景", "讨论默认值"):
        page.reload()
        page.get_by_text(action, exact=True).click()
        if action == "讨论默认值":
            page.get_by_label("关闭设置").click()
        page.evaluate("releaseGroups()")
        expect(chip).to_have_attribute("aria-pressed", "true")
    page.get_by_text("辩论", exact=True).click()
    topic.fill("Check chair")
    with page.expect_response("**/api/debates"):
        page.get_by_text("开始辩论", exact=True).click()
    assert not submitted[-1]["studio"]["host"]
    book["defaults"] = []
    # A complete mention entered while loading should be applied once.
    page.reload()
    topic.fill("@team How to ship?")
    page.evaluate("releaseGroups()")
    expect(topic).to_have_value("How to ship?")
    expect(chip).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_text("已临时调整，原组不变。")).to_have_count(0)
    for text in ("@Override", "@media 查询怎么写"):
        topic.fill(text)
        chip.click()
        expect(topic).to_have_value(text)
        with page.expect_response("**/api/debates"):
            page.get_by_text("开始快聊", exact=True).click()
        assert submitted[-1]["topic"] == text
        assert submitted[-1]["participants"][0]["model"] == "Beta"
    topic.fill("@Te")
    chip.click()
    expect(topic).to_have_value("")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    # Global defaults must not replace a selected group. A fresh standalone
    # discussion uses them immediately and a local override never writes back.
    page.get_by_text("讨论默认值", exact=True).click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("辩论最多轮数").select_option("5")
    dialog.get_by_label("联网搜索").select_option("off")
    dialog.get_by_label("发言评分", exact=True).uncheck()
    dialog.get_by_label("总结模型兼任主持").select_option("on")
    dialog.get_by_text("保存讨论默认值").click()
    expect(dialog.get_by_text("默认设置已保存")).to_be_visible()
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
    dialog.get_by_label("关闭设置").click()
    expect(page.get_by_text("开始快聊", exact=True)).to_be_visible()
    page.reload()
    page.evaluate("releaseGroups()")
    expect(page.get_by_text("开始辩论", exact=True)).to_be_enabled()
    topic.fill("Testing saved defaults")
    with page.expect_response("**/api/debates"):
        page.get_by_text("开始辩论", exact=True).click()
    assert submitted[-1]["maxRounds"] == 5 and submitted[-1]["searchMode"] == "off"
    assert submitted[-1]["studio"]["host"] and not submitted[-1]["studio"]["scoring"]
    page.get_by_text("调整阵容", exact=True).click()
    page.get_by_text("仅调整本场设置", exact=True).click()
    page.get_by_label("辩论最多轮数").select_option("2")
    with page.expect_response("**/api/debates"):
        page.get_by_text("开始辩论", exact=True).click()
    assert submitted[-1]["maxRounds"] == 2
    assert fixtures["settings"]["settings"]["defaultMaxRounds"] == 5
    chip.click()
    page.get_by_text("调整阵容", exact=True).click()
    page.get_by_text("仅调整本场设置", exact=True).click()
    score = page.get_by_label("发言评分", exact=True)
    score.check()
    page.get_by_label("总结模型兼任主持").select_option("off")
    expect(score).to_be_disabled()
    expect(score).not_to_be_checked()
    page.get_by_text("管理组", exact=True).click()
    with page.expect_response("**/api/groups"):
        page.get_by_text("更新此组", exact=True).click()
    assert not book["groups"][0]["scoring"]
    chip.click()
    page.get_by_text("管理组", exact=True).click()
    page.get_by_text("删除", exact=True).click()
    page.get_by_text("确认删除并解除默认关联", exact=True).click()
    expect(chip).to_have_count(0)
    with page.expect_response("**/api/debates"):
        page.get_by_text("开始辩论", exact=True).click()
    assert submitted[-1]["maxRounds"] == 5 and submitted[-1]["studio"]["host"]
    # History actions are always visible on touch screens. Managing a row
    # must never select it or start a new debate.
    records = fixtures["debates"]["debates"]
    for key in ("recent", "past"):
        records.append(dict(id=key, title=key, pinned=False, topic="Original", context="", turns=[],
                            status="consensus", participants=[], participantCount=0, currentRound=2,
                            maxRounds=2, synthesisContent="Answer", synthesisSources=[], updatedAt=1, createdAt=1))
    records[1]["turns"] = [dict(id="s1", debateId="past", roundNumber=1, roundType="opening",
        participantId="seat-a", displayName="Alpha", anonymousLabel="方案 A", content="## Plan A",
        citations=[dict(url="https://example.org/source")], toolEvents=[], status="done", durationMs=1)]
    project = dict(id="proj", name="Research", debateCount=1, decisions=[], evidence=[], notes=[])
    fixtures["projects"]["projects"] = [project]
    fixtures["projects/proj"] = dict(project=project)
    fixtures["projects/proj/files"] = dict(files=[dict(id="s1", title="Research note", folder="Alpha", note=True)])
    fixtures["projects/proj/files/s1"] = dict(markdown="# Evidence")
    page.reload()
    page.evaluate("releaseGroups()")
    nav = page.get_by_label("讨论菜单")
    nav.click()
    def manage(name):
        page.get_by_role("button", name="管理讨论 · " + name).click()
    manage("past")
    dialog.get_by_text("重命名", exact=True).click()
    dialog.get_by_label("讨论标题").fill("  历史讨论  ")
    dialog.get_by_text("保存", exact=True).click()
    manage("历史讨论")
    dialog.get_by_text("置顶", exact=True).click()
    expect(page.get_by_role("button", name="管理讨论 · ").first).to_have_accessible_name("管理讨论 · 历史讨论")
    assert not urlparse(page.url).fragment
    manage("历史讨论")
    dialog.get_by_text("删除", exact=True).click()
    dialog.get_by_text("取消", exact=True).click()
    assert len(records) == 2
    page.get_by_text("历史讨论", exact=True).click()
    expect(page.get_by_role("heading", name="历史讨论")).to_be_visible()
    page.evaluate("Object.defineProperty(navigator, 'clipboard', {value: undefined})")
    page.get_by_text("第 1 轮", exact=True).click()
    turn = page.locator("#turn-s1")
    turn.get_by_text("复制", exact=True).click()
    expect(turn.get_by_text("已复制")).to_be_visible()
    with page.expect_download() as saved:
        turn.get_by_text("下载 .md").click()
    md = saved.value.path().read_text()
    assert "## Plan A" in md and "https://example.org/source" in md
    nav.click()
    manage("历史讨论")
    dialog.get_by_text("删除", exact=True).click()
    dialog.get_by_text("确认删除", exact=True).click()
    expect(topic).to_be_visible()
    assert [d["id"] for d in records] == ["recent"]
    expect(page).to_have_url("http://localhost/")
    page.set_viewport_size({"width": 1280, "height": 840})
    manage("recent")
    expect(dialog.get_by_text("导出 Markdown")).to_have_attribute("href", "/api/debates/recent/export")
    with page.expect_download() as export:
        dialog.get_by_text("导出 Markdown").click()
    assert export.value.suggested_filename == "recent.md", export.value.suggested_filename
    manage("recent")
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    page.set_viewport_size({"width": 390, "height": 844})
    nav.click()
    page.locator("#navigation select").first.select_option("proj")
    page.get_by_title("项目知识库", exact=True).click()
    page.get_by_text("Markdown 文件", exact=True).click()
    page.locator("summary", has_text="Alpha").click()
    page.get_by_text("Research note.md", exact=False).click()
    expect(page.locator("pre", has_text="# Evidence")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    with page.expect_download() as note:
        page.get_by_text("下载 .md").click()
    assert note.value.path().read_text() == "# Evidence"
    # The search backend references a saved official provider. A gateway
    # using the same preset must never be a candidate for key reuse.
    preset = dict(id="deepseek", name="DeepSeek", shortName="DeepSeek", protocol="openai-chat",
                  baseUrl="https://api.deepseek.com/v1", supportsNativeSearch=True,
                  defaultModel="deepseek-flash", models=["deepseek-flash", "deepseek-v4-pro"])
    fixtures["presets"]["presets"] = [preset]
    account = dict(preset, id="ds", kind="api", presetId="deepseek", hasKey=True,
                   enabled=True, extra={}, searchMode="auto", keyPreview="mock")
    providers.extend([account, dict(account, id="proxy", baseUrl="https://example.org")])
    page.reload()
    page.evaluate("releaseGroups()")
    page.get_by_text("讨论默认值", exact=True).click()
    expect(dialog.get_by_label("小兵选择").locator("option[value=ds]")).to_have_count(1)
    expect(dialog.get_by_label("小兵选择").locator("option[value=proxy]")).to_have_count(0)
    dialog.get_by_role("button", name="API", exact=True).click()
    dialog.get_by_role("button", name="DeepSeek 原生联网").click()
    expect(dialog.get_by_text("官方 deepseek-flash", exact=False)).to_be_visible()
    dialog.get_by_role("button", name="联网搜索", exact=True).click()
    dialog.locator("select").first.select_option("deepseek")
    expect(dialog.get_by_label("复用 DeepSeek API 账户")).to_have_value("ds")
    expect(dialog.get_by_text("测试搜索", exact=True)).to_be_disabled()
    dialog.get_by_text("保存搜索配置", exact=True).click()
    expect(dialog.get_by_text("测试搜索", exact=True)).to_be_enabled()
    assert fixtures["settings"]["settings"]["search"]["deepseekProviderId"] == "ds"
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
    browser.close()
    print("Discussion group browser checks passed")
