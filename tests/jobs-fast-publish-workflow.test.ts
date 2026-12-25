import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { CDN_ASSET_ORIGIN } from "../build-plugins/shared/cdnAssetOffloadRx.mjs";

const read = (file: string) => readFileSync(resolve(file), "utf8");
const workflowText = read(".github/workflows/jobs-fast-publish.yml");
const workflow = parse(workflowText) as any;
const events = workflow.on ?? workflow["on"];

describe("active jobs fast-publish workflow", () => {
  it("runs on crawler updates and a 30-minute fallback, with manual dry-run as the safe default", () => {
    expect(events.schedule).toEqual([{ cron: "*/30 * * * *" }]);
    expect(events.push.paths).toContain("data/jobs/by-crawler/**/*.json");
    expect(events.workflow_dispatch.inputs.dry_run.default).toBe(true);
    expect(workflow.concurrency).toEqual({
      group: "jobs-fast-publish",
      "cancel-in-progress": false,
    });
  });

  it("admits scheduled publishing only when Remote Config is true and caps every publish batch", () => {
    expect(workflowText).toContain("JOBS_FAST_PUBLISH_ENABLED");
    expect(workflowText).toContain("MANUAL_DRY_RUN");
    expect(workflowText).toContain(
      "npx --no-install tsx scripts/publish-jobs-fast.mjs --dry-run",
    );
    expect(workflowText).toContain(
      "npx --no-install tsx scripts/publish-jobs-fast.mjs --publish",
    );
    const runner = read("scripts/publish-jobs-fast.mjs");
    expect(runner).toContain("const MAX_PAGES_PER_RUN = 200;");
    expect(runner).toContain('policy: "skip"');
  });

  it("prepares the dataset like the full build, or it removes the full build's live pages from the sitemaps", () => {
    // Steps of the deploy that follow the assembly and neither rewrite nor check
    // the active dataset. A new deploy step must land here or in the fast lane.
    const leavesDatasetAlone = [
      "Save assemble-jobs cache",
      "SEO position tracking (non-blocking)",
    ];
    const deploySteps = parse(read(".github/workflows/deploy.yml")).jobs.prep.steps as any[];
    const from = deploySteps.findIndex((step) => step.run?.includes("assemble-jobs-dataset.mjs"));
    const to = deploySteps.findIndex((step) => step.run?.includes("build-employer-profiles.mjs"));
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);
    const preparation = deploySteps.slice(from + 1, to)
      .filter((step) => !leavesDatasetAlone.includes(step.name));
    expect(preparation.map((step) => step.run)).toEqual([
      "npm run audit:active-jobs-regression",
      "node scripts/cleanup-jobs.mjs",
    ]);

    const fastSteps = workflow.jobs.publish.steps as any[];
    const assembly = fastSteps.findIndex((step) => step.run?.includes("assemble-jobs-dataset.mjs"));
    const publish = fastSteps.findIndex((step) => step.id === "fast-publish");
    const prepared = fastSteps.slice(assembly + 1, publish);
    expect(prepared.map((step) => ({ run: step.run, env: step.env })))
      .toEqual(preparation.map((step) => ({ run: step.run, env: step.env })));
    expect(prepared.every((step) => !step["continue-on-error"])).toBe(true);
  });

  it("opens an issue when a mass sitemap removal is blocked, and closes it on the first run under the cap", () => {
    expect(read("scripts/publish-jobs-fast.mjs")).toContain("blocked_sitemap_removals=${result.blockedRemovals");
    expect(workflow.jobs.publish.outputs.blocked_sitemap_removals)
      .toBe("${{ steps.fast-publish.outputs.blocked_sitemap_removals }}");
    const alarm = workflow.jobs["sitemap-removal-alarm"];
    expect(alarm.needs).toBe("publish");
    expect(alarm.permissions.issues).toBe("write");
    const [open, close] = alarm.steps.filter((step: { run?: string }) => step.run?.includes("github-issue-creator.mjs"));
    expect(open.if).toBe("env.BLOCKED != '0'");
    expect(open.run).not.toContain("--resolve");
    expect(close.if).toBe("env.BLOCKED == '0'");
    expect(close.run).toContain("--resolve");
    // The new jobs are still notified to Google: the alarm does not turn the publisher red.
    expect(workflow.jobs["indexing-top-up"].needs).toBe("publish");
  });

  it("queues the full deploy when a fast shard refuses a history-cap flatten", () => {
    const render = workflow.jobs.publish.steps.find(
      (step: { id?: string }) => step.id === "fast-publish",
    );
    const recovery = workflow.jobs.publish.steps.find(
      (step: { name?: string }) => step.name === "Queue full deploy for section tree layout preflight",
    );
    const shardWriter = read("scripts/lib/push-section-shard.sh");

    expect(render.env.JOBS_FAST_HISTORY_CAP_MARKER).toBe(
      "${{ runner.temp }}/jobs-fast-history-cap-required",
    );
    expect(shardWriter).toContain("JOBS_FAST_HISTORY_CAP_MARKER");
    expect(recovery.run).toContain("jobs-fast-history-cap-required");
    expect(recovery.run).toContain("scripts/ci/deploy-rearm-request.mjs");
    expect(recovery.if).toContain("steps.fast-publish.outcome == 'failure'");

    const historyMarkerBranchStart = recovery.run.indexOf('if [ -f "$history_cap_marker" ]; then');
    const sectionMarkerBranchStart = recovery.run.indexOf('elif [ -f "$section_marker" ]; then');
    expect(historyMarkerBranchStart).toBeGreaterThanOrEqual(0);
    expect(sectionMarkerBranchStart).toBeGreaterThan(historyMarkerBranchStart);

    const historyMarkerBranch = recovery.run.slice(historyMarkerBranchStart, sectionMarkerBranchStart);
    const sectionMarkerBranch = recovery.run.slice(sectionMarkerBranchStart);
    expect(historyMarkerBranch).toContain("--reason jobs-fast-history-cap-recovery");
    expect(historyMarkerBranch).not.toContain("--reason section-tree-layout-preflight-required");
    expect(sectionMarkerBranch).toContain("--reason section-tree-layout-preflight-required");
    expect(sectionMarkerBranch).not.toContain("--reason jobs-fast-history-cap-recovery");
  });

  it("renders dry-run and publish HTML with the deploy CDN and static build ID policy", () => {
    const deployEnv = parse(read(".github/workflows/deploy.yml")).jobs["build-locale"].env;
    const renderSteps = workflow.jobs.publish.steps.filter(
      (step: { run?: string }) => step.run?.includes("tsx scripts/publish-jobs-fast.mjs"),
    );
    expect(renderSteps).toHaveLength(1);
    expect(deployEnv.ASSET_CDN).toBe(CDN_ASSET_ORIGIN);
    expect(deployEnv.STATIC_BUILD_ID_META).toBeTruthy();
    expect(renderSteps[0].env).toMatchObject({
      ASSET_CDN: deployEnv.ASSET_CDN,
      STATIC_BUILD_ID_META: deployEnv.STATIC_BUILD_ID_META,
    });
  });

  it("retains both failing dry-run versions for three days", () => {
    const steps = workflow.jobs.publish.steps;
    const render = steps.find((step: { id?: string }) => step.id === "fast-publish");
    const artifact = steps.find((step: { name?: string }) => step.name === "Upload dry-run parity mismatch");
    expect(render.env.JOBS_FAST_PARITY_ARTIFACT_DIR).toBe("${{ runner.temp }}/jobs-fast-parity");
    expect(artifact.if).toContain("inputs.dry_run == true");
    expect(artifact.if).toContain("steps.fast-publish.outcome == 'failure'");
    expect(artifact.with).toMatchObject({
      path: `${render.env.JOBS_FAST_PARITY_ARTIFACT_DIR}/**/*.html`,
      "retention-days": 3,
      "if-no-files-found": "ignore",
    });
  });

  it("keeps the list of the URLs every run takes out of the sitemaps, failed runs included", () => {
    const steps = workflow.jobs.publish.steps;
    const render = steps.find((step: { id?: string }) => step.id === "fast-publish");
    const artifact = steps.find((step: { name?: string }) => step.name === "Upload sitemap removal list");
    expect(artifact.if).toContain("always()");
    expect(artifact.with.path).toBe(render.env.JOBS_FAST_REMOVALS_FILE);
    const publisher = read("scripts/publish-jobs-fast.mjs");
    expect(publisher).toContain("process.env.JOBS_FAST_REMOVALS_FILE");
  });

  it("shares per-shard and sitemap writer leases with the full publisher", () => {
    const deployPublish = read(".github/workflows/deploy-publish.yml");
    const itPushHelper = read("scripts/ci/push-it-shard-group.sh");
    expect(deployPublish).toContain("scripts/ci/with-shard-writer-lock.mjs");
    expect(itPushHelper).toContain("scripts/ci/with-shard-writer-lock.mjs");
    expect(deployPublish).toContain(
      "--section __sitemaps__ --locale it --policy wait",
    );
    expect(workflowText).toContain("environment: shard-secrets-overflow");
  });
});

describe("adoption measure and relaunch wiring", () => {
  const parsed = () => parse(read(".github/workflows/jobs-fast-publish.yml")) as any;

  it("measures adoption only on a manual dry run that asks for it", () => {
    const workflow = parsed();
    expect(workflow.on.workflow_dispatch.inputs.adopt_dry_run.default).toBe(false);
    const render = workflow.jobs.publish.steps.find((step: any) => step.id === "fast-publish");
    expect(render.env.JOBS_FAST_ADOPT_DRY_RUN).toContain("inputs.dry_run == true && inputs.adopt_dry_run == true");
  });

  it("starts the next run only when the publisher asked for it, from main, with a publishing dispatch", () => {
    const workflow = parsed();
    expect(workflow.on.workflow_dispatch.inputs.relaunch_depth.default).toBe(0);
    expect(workflow.jobs.publish.outputs.relaunch_depth).toBe("${{ steps.fast-publish.outputs.relaunch_depth }}");
    const job = workflow.jobs.relaunch;
    expect(job.needs).toBe("publish");
    // No always(): a failed publish job skips it.
    expect(job.if).toBe("needs.publish.outputs.relaunch_depth != '' && github.ref == 'refs/heads/main'");
    expect(job.permissions).toEqual({ actions: "write" });
    expect(job.steps).toHaveLength(1);
    expect(job.steps[0].run).toContain("gh workflow run jobs-fast-publish.yml --ref main -f dry_run=false -f relaunch_depth=");
    expect(read("scripts/publish-jobs-fast.mjs")).toContain("relaunch_depth=${relaunch.relaunch ? relaunch.depth : ''}");
  });
});
