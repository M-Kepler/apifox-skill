/** 浏览器只用于用户要求的展示或截图；不传递 Apifox 访问配置。 */
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { basename, isAbsolute, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";

import { setTimeout as wait } from "node:timers/promises";

function browser(screenshot = false) {
  const chrome =
    process.env.ProgramFiles + "/Google/Chrome/Application/chrome.exe";
  const edge =
    process.env["ProgramFiles(x86)"] + "/Microsoft/Edge/Application/msedge.exe";
  const list = process.env.PREVIEW_BROWSER
    ? [process.env.PREVIEW_BROWSER]
    : process.platform === "win32"
      ? [
          ...(screenshot ? [chrome, edge] : [edge, chrome]),
          process.env.LOCALAPPDATA + "/Google/Chrome/Application/chrome.exe",
        ]
      : [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/usr/bin/google-chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
        ];
  const exe = list.find((s) => s && isAbsolute(s) && existsSync(s));
  if (!exe)
    throw new Error(
      "未找到 Chrome 或 Edge，使用 PREVIEW_BROWSER 指定本机浏览器。",
    );
  return exe;
}
export async function capture(file, png) {
  const url = pathToFileURL(file).href;
  const exe = browser(true);
  const root = realpathSync(tmpdir());
  const temp = mkdtempSync(join(root, "api-preview-"));
  const image = join(temp, "frame.png");
  try {
    // 使用隔离的临时目录，防止浏览器把截图请求交给现有窗口。
    const options = [
      "--headless=new",
      "--disable-extensions",
      "--disable-background-networking",
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--window-size=1280,900",
      "--force-device-scale-factor=1",
      "--user-data-dir=" + join(temp, "profile"),
      "--screenshot=" + image,
      url,
    ];
    const result = spawnSync(exe, options, {
      env: browserEnv(),
      windowsHide: true,
      encoding: "utf8",
      timeout: 20000,
    });
    // Edge 启动进程可能提前退出；确认 PNG 尾部标记已写入后再交付。
    for (let i = 0; i < 100 && !result.error; i++) {
      if (existsSync(image)) {
        const bytes = readFileSync(image);
        if (
          bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
          bytes.subarray(-8, -4).toString() === "IEND"
        ) {
          writeFileSync(png, bytes, { mode: 0o600 });
          return;
        }
      }
      await wait(80);
    }
    throw new Error(
      "浏览器截图失败，HTML 已保留。" +
        (result.error?.message ||
          result.stderr?.slice(-200) ||
          "状态 " + result.status),
    );
  } finally {
    try {
      if (
        realpathSync(temp) !== temp ||
        dirname(temp) !== root ||
        !basename(temp).startsWith("api-preview-")
      )
        throw new Error("临时路径发生变化");
      for (let attempt = 0; attempt < 12; attempt++) {
        try {
          rmSync(temp, { recursive: true, force: true });
          break;
        } catch (err) {
          if (
            attempt === 11 ||
            !["EPERM", "ENOTEMPTY", "EBUSY"].includes(err.code)
          )
            throw err;
          await wait(250);
        }
      }
    } catch (e) {
      console.warn("临时浏览器目录未清理：" + e.message);
    }
  }
}

function browserEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^APIFOX_/i.test(k)) delete env[k];
  return env;
}

// 只报告启动请求是否成功。用户关掉标签页不能代替聊天中的确认。
export async function openPreview(file) {
  try {
    const proc = spawn(browser(), [pathToFileURL(file).href], {
      env: browserEnv(),
      detached: true,
      stdio: "ignore",
    });
    await new Promise((ok, fail) => {
      proc.once("spawn", ok);
      proc.once("error", fail);
    });
    proc.unref();
  } catch (error) {
    console.error(
      "Browser launch failed, open the saved preview manually:",
      error.message,
    );
  }
}
