import { execFile } from "node:child_process";
import { bad, json } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Fixed PowerShell script: shows the Windows folder window in front of other windows.
 * The start folder comes in through the ROOM_START environment variable, never in the script text,
 * so nothing the browser sends can become a command.
 */
const PS = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; WindowState = 'Minimized' }",
  "$o.Show(); $o.Hide()",
  "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$d.Description = 'Choose a folder for The Room'",
  "$d.ShowNewFolderButton = $true",
  "try { $d.UseDescriptionForTitle = $true } catch {}",
  "if ($env:ROOM_START -and (Test-Path -LiteralPath $env:ROOM_START -PathType Container)) { $d.SelectedPath = $env:ROOM_START }",
  "if ($d.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
  "$o.Dispose()",
].join("; ");

/** One window at a time: a second click while it's open is refused instead of stacking windows. */
let open = false;

/** Owner-only (localhost + same-origin, enforced in proxy.ts). Returns the chosen folder, or "" if cancelled. */
export async function POST(req: Request) {
  if (process.platform !== "win32") return bad("The Browse window is Windows-only for now. Paste a folder path instead.", 501);
  if (open) return bad("The folder window is already open. Check your taskbar.", 409);
  const body = await req.json().catch(() => ({}));
  const start = typeof body?.start === "string" && body.start.length < 1000 ? body.start : "";
  open = true;
  try {
    return await new Promise<Response>((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", PS],
        { timeout: 300_000, windowsHide: true, env: { ...process.env, ROOM_START: start } },
        (err, stdout) => {
          const picked = String(stdout || "").trim();
          if (picked) return resolve(json({ path: picked }));
          if (err && (err as NodeJS.ErrnoException & { killed?: boolean }).killed) return resolve(bad("The folder window timed out after 5 minutes.", 504));
          if (err) return resolve(bad("Couldn't open the folder window. Paste a folder path instead.", 500));
          resolve(json({ path: "" })); // cancelled: nothing changes
        });
    });
  } finally { open = false; }
}
