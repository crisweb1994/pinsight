#!/usr/bin/env node
import { startCanvasServer } from '@pinsight/server';
import { cac } from 'cac';
import {
  ensureTrialLogTemplate,
  installUiExploreSkill,
  type SkillTarget,
} from './init-skill.js';
import { runStdioMcpServer } from './mcp-server.js';
import { computeStats, formatStatsReport } from './stats.js';

const cli = cac('pinsight');

cli
  .command('mcp', 'Start the stdio MCP server for Coding Agents')
  .option('--root <dir>', 'Explicit frontend workspace root path')
  .action(async (opts: { root?: string }) => {
    await runStdioMcpServer({ defaultRoot: opts.root });
  });

cli
  .command('start', 'Start the local canvas server standalone')
  .option('--root <dir>', 'Frontend workspace root path', { default: process.cwd() })
  .option('--vite-origin <url>', 'Host Vite origin', { default: 'http://localhost:5173' })
  .option('--port <port>', 'Preferred canvas server port', { default: 4310 })
  .action(async (opts: { root: string; viteOrigin: string; port: number }) => {
    const handle = await startCanvasServer({
      workspaceRoot: opts.root,
      viteOrigin: opts.viteOrigin,
      port: Number(opts.port),
    });
    console.log(`pinsight canvas server listening at ${handle.canvasUrl}`);
    const cleanup = async () => {
      await handle.close();
      process.exit(0);
    };
    process.on('SIGINT', () => void cleanup());
    process.on('SIGTERM', () => void cleanup());
  });

cli
  .command('init-skill', 'Install the ui-explore Design Skill into the project')
  .option('--root <dir>', 'Target project root', { default: process.cwd() })
  .option('--target <target>', 'Harness target: dsh | claude | cursor', { default: 'dsh' })
  .action(async (opts: { root: string; target: SkillTarget }) => {
    const installed = await installUiExploreSkill(opts.root, opts.target);
    const trialLog = await ensureTrialLogTemplate(opts.root);
    console.log(`Installed ui-explore skill to: ${installed}`);
    if (trialLog.created) {
      console.log(`Created M0 trial log template: ${trialLog.path}`);
    }
  });

cli
  .command('stats', 'Print M0 validation metrics dashboard from .events.jsonl')
  .option('--root <dir>', 'Target project root', { default: process.cwd() })
  .action(async (opts: { root: string }) => {
    const summary = await computeStats(opts.root);
    console.log(formatStatsReport(summary));
  });

cli.help();
cli.version('0.1.0');
cli.parse();
