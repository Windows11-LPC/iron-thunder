"""Screenshot helper for the local preview pages using the bundled Playwright."""
import asyncio
import json
import sys
from playwright.async_api import async_playwright


async def shot(url, out, width=1400, height=900, wait_ready=True, timeout=60000):
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="msedge", headless=True, args=["--use-angle=default"])
        page = await browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
        logs = []
        page.on("console", lambda m: logs.append(f"{m.type}: {m.text}"))
        page.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
        await page.goto(url, wait_until="domcontentloaded", timeout=timeout)
        err = None
        if wait_ready:
            try:
                await page.wait_for_function("window.__ready === true || window.__error", timeout=timeout)
                err = await page.evaluate("window.__error")
                stats = await page.evaluate("window.__stats || null")
            except Exception as e:  # noqa: BLE001
                err = f"timeout: {e}"
                stats = None
        else:
            stats = None
            await page.wait_for_timeout(1500)
        await page.screenshot(path=out)
        info = await page.evaluate("document.getElementById('info')?.textContent || ''")
        print(json.dumps({"out": out, "error": err, "stats": stats, "info": info, "logs": logs[-20:]}, ensure_ascii=False, indent=1))
        await browser.close()


if __name__ == "__main__":
    url = sys.argv[1]
    out = sys.argv[2]
    w = int(sys.argv[3]) if len(sys.argv) > 3 else 1400
    h = int(sys.argv[4]) if len(sys.argv) > 4 else 900
    asyncio.run(shot(url, out, w, h))
