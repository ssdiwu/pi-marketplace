// ---------------------------------------------------------------------------
// marketplace_install — Audit → Confirm → Install
// ---------------------------------------------------------------------------

import { Type, type Static } from "typebox";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { fullAudit, type AuditReport } from "../security.js";
import { formatAuditReport } from "../format.js";
import { renderCollapsibleMarkdown, formatRiskBadge } from "../render.js";

const Params = Type.Object({
  name: Type.String({ description: "Package name to install (e.g., 'pi-mcp-adapter')" }),
  deepScan: Type.Optional(Type.Boolean({
    description: "Run source code scan before installing (default: true)",
  })),
});

type ParamsType = Static<typeof Params>;

export interface InstallConfirmation {
  title: string;
  message: string;
}

/**
 * The single source of truth for the install gate. Detection (`overallRisk`)
 * and coverage (`scanStatus`) are separate questions: a scan that never ran
 * cannot pass, however few findings it produced.
 */
export function buildInstallConfirmation(report: AuditReport): InstallConfirmation {
  const isHighRisk = report.overallRisk === "critical" || report.overallRisk === "high";

  if (isHighRisk) {
    return {
      title: `⚠️ High Risk — Install ${report.packageName}?`,
      message: [
        `⚠️ **${report.overallRisk.toUpperCase()} RISK** detected in ${report.packageName}!`,
        "",
        `Found ${report.findings.length} issue(s) (${report.findings.filter((f) => f.severity === "critical" || f.severity === "high").length} high/critical).`,
        "",
        `**Summary**: ${report.summary}`,
        "",
        `Are you sure you want to install \`${report.packageName}\`?`,
      ].join("\n"),
    };
  }

  if (report.scanStatus !== "complete") {
    return {
      title: `⚠️ Audit Incomplete — Install ${report.packageName}?`,
      message: [
        `⚠️ **Audit incomplete for ${report.packageName}** — ${report.scanStatus === "failed" ? "the source scan failed" : report.scanStatus === "skipped" ? "the source scan was skipped" : "the source scan did not complete"}.`,
        "",
        "Only package metadata was checked. No findings does not mean the package is safe.",
        "",
        `**Summary**: ${report.summary}`,
        "",
        `Install \`${report.packageName}\` without a source scan?`,
      ].join("\n"),
    };
  }

  return {
    title: `Install ${report.packageName}?`,
    message: [
      `✅ Audit passed for **${report.packageName}** (risk level: ${report.overallRisk})`,
      "",
      `${report.findings.length} finding(s) found. ${report.summary}`,
      "",
      `Install \`${report.packageName}\` now?`,
    ].join("\n"),
  };
}

export const marketplace_install = {
  name: "marketplace_install",
  label: "Install Package",
  description:
    "Security audit a pi package, present findings to user for confirmation, then install via `pi install`. Never installs without user approval.",
  promptSnippet:
    "Audit and install a pi package with security review and user confirmation",
  promptGuidelines: [
    "Use marketplace_install when the user explicitly asks to install a pi package.",
    "This tool ALWAYS runs an audit first, then asks for confirmation before installing.",
    "Never skip the audit step — even if the user says 'just install it'.",
    "If the user cancels confirmation, report that installation was cancelled.",
  ],
  parameters: Params,

  async execute(_id: string, params: ParamsType, _signal: unknown, _onUpdate: unknown, ctx: ExtensionContext) {
    if (!ctx) {
      return {
        content: [{ type: "text" as const, text: "Install requires UI context (not available in non-interactive mode)." }],
        details: { packageName: params.name, installed: false, riskLevel: "info" as const },
      };
    }

    try {
      const report = await fullAudit(params.name, params.deepScan ?? true);
      const auditOutput = formatAuditReport(report);
      const { title, message } = buildInstallConfirmation(report);

      const confirmed = await ctx.ui.confirm(title, message);

      if (!confirmed) {
        return {
          content: [{
            type: "text" as const,
            text: ["❌ Installation cancelled by user.", "", "Audit report for reference:", auditOutput].join("\n"),
          }],
          details: { packageName: params.name, installed: false, riskLevel: report.overallRisk, scanStatus: report.scanStatus },
        };
      }

      const installResult = await runPiInstall(params.name);

      return {
        content: [{
          type: "text" as const,
          text: [
            `✅ **${params.name}** installed successfully!`,
            installResult.stdout.trim(),
            installResult.stderr.trim(),
            "Run `/reload` if pi is already running to load the new package.",
            "",
            "---",
            "Audit Report:",
            auditOutput,
          ].filter(Boolean).join("\n"),
        }],
        details: { packageName: params.name, installed: true, riskLevel: report.overallRisk, scanStatus: report.scanStatus },
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: "text" as const, text: `Installation failed: ${msg}` }],
        details: { packageName: params.name, installed: false, riskLevel: "info", error: msg },
      };
    }
  },

  renderResult(result: any, options: any, theme: any) {
    const name = (result.details?.packageName as string | undefined) ?? "?";
    const installed = result.details?.installed as boolean | undefined;
    const risk = (result.details?.riskLevel as string | undefined) ?? "info";
    const scanStatus = (result.details?.scanStatus as string | undefined) ?? "complete";
    const auditLabel = scanStatus === "complete"
      ? formatRiskBadge(risk)
      : `⚠️ INCOMPLETE (${risk.toUpperCase()})`;
    const summary = installed
      ? `📥 Installed ${name} (Audit: ${auditLabel})`
      : `📥 Install ${installed === false ? "cancelled" : "attempted"}: ${name}`;
    return renderCollapsibleMarkdown(result, options, theme, summary);
  },
};

async function runPiInstall(name: string): Promise<{ stdout: string; stderr: string }> {
  return await new Promise((resolve, reject) => {
    execFile("pi", ["install", `npm:${name}`], { timeout: 60_000 }, (err, stdout, stderr) => {
      if (err) {
        const reason = err.killed
          ? `pi install timed out or was killed${err.signal ? ` (signal: ${err.signal})` : ""}`
          : err.message;
        reject(new Error(`${reason}${stderr ? `\n${stderr}` : ""}`));
        return;
      }
      resolve({ stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });
}
