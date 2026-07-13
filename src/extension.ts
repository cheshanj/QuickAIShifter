import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as path from 'path';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';

const AGENT_IDS = ['sol', 'terra', 'fable', 'sonnet', 'opus', 'codex'] as const;
type AgentId = typeof AGENT_IDS[number];
type Mode = 'review' | 'implement' | 'plan' | 'handoff' | 'debug' | 'docs';

interface AgentProfile {
  display_name: string;
  tool_family: string;
  default_mode: Mode;
  brain_power: string;
  speed: string;
  mission: string;
  output_style: string;
}

interface Roster {
  version: number;
  agents: Record<AgentId, AgentProfile>;
}

interface WorkspaceSnapshot {
  sessionId: string;
  workspaceName: string;
  workspacePath: string;
  branch: string;
  activeFile: string | null;
  openFiles: string[];
  dirtyFiles: string[];
  selectedText: string;
  lastSeen: string;
}

interface CurrentTask {
  title?: string;
  goal?: string;
  status?: string;
  currentRole?: string;
  notes?: string;
  constraints?: string;
  verification?: string;
  remainingWork?: string;
}

let statusBar: vscode.StatusBarItem;
let heartbeatTimer: NodeJS.Timeout | undefined;
let heartbeatDebounceTimer: NodeJS.Timeout | undefined;

export function activate(context: vscode.ExtensionContext) {
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 80);
  statusBar.text = '$(git-compare) Shift';
  statusBar.tooltip = 'Quick Agent Shifting: pick the next role';
  statusBar.command = 'quickAgentShift.pickRole';
  statusBar.show();
  context.subscriptions.push(statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand('quickAgentShift.pickRole', () => pickRoleAndGenerate(context)),
    vscode.commands.registerCommand('quickAgentShift.generateSolReview', () => generateHandoff(context, 'sol', 'review')),
    vscode.commands.registerCommand('quickAgentShift.generateTerraImplement', () => generateHandoff(context, 'terra', 'implement')),
    vscode.commands.registerCommand('quickAgentShift.generateFableReview', () => generateHandoff(context, 'fable', 'review')),
    vscode.commands.registerCommand('quickAgentShift.generateOpusPlan', () => generateHandoff(context, 'opus', 'plan')),
    vscode.commands.registerCommand('quickAgentShift.generateCodexImplement', () => generateHandoff(context, 'codex', 'implement')),
    vscode.commands.registerCommand('quickAgentShift.openCurrentTask', () => openCurrentTaskFile()),
    vscode.commands.registerCommand('quickAgentShift.openSessionsFolder', () => openSessionsFolder())
  );

  void writeHeartbeat();
  heartbeatTimer = setInterval(() => void writeHeartbeat(), 15000);
  context.subscriptions.push({ dispose: () => heartbeatTimer && clearInterval(heartbeatTimer) });

  vscode.window.onDidChangeActiveTextEditor(() => scheduleHeartbeat(), null, context.subscriptions);
  vscode.workspace.onDidChangeTextDocument(() => scheduleHeartbeat(), null, context.subscriptions);
  vscode.workspace.onDidSaveTextDocument(() => scheduleHeartbeat(), null, context.subscriptions);
}

export function deactivate() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
  }
  if (heartbeatDebounceTimer) {
    clearTimeout(heartbeatDebounceTimer);
  }
}

async function pickRoleAndGenerate(context: vscode.ExtensionContext) {
  const roster = await loadRoster();
  const choice = await vscode.window.showQuickPick(
    AGENT_IDS.map((id) => ({
      label: roster.agents[id].display_name,
      description: `${id} / ${roster.agents[id].default_mode}`,
      detail: roster.agents[id].mission,
      id
    })),
    { placeHolder: 'Choose the next role/model for this handoff' }
  );

  if (!choice) {
    return;
  }

  await generateHandoff(context, choice.id, roster.agents[choice.id].default_mode);
}

async function generateHandoff(context: vscode.ExtensionContext, agentId: AgentId, mode: Mode) {
  const workspace = getPrimaryWorkspace();
  if (!workspace) {
    void vscode.window.showWarningMessage('Open a workspace before generating a handoff.');
    return;
  }

  const roster = await loadRoster();
  const snapshot = await collectWorkspaceSnapshot(workspace);
  const task = await readCurrentTask(workspace);
  const defaultPrompt = getConfig().get<string>('defaultTaskPrompt') ?? 'Describe the current task.';
  const taskText = await vscode.window.showInputBox({
    title: `Generate ${roster.agents[agentId].display_name} handoff`,
    prompt: 'What should this role do next?',
    value: task.goal || task.title || defaultPrompt
  });

  if (!taskText) {
    return;
  }

  const prompt = buildPrompt(roster.agents[agentId], agentId, mode, taskText, task, snapshot);
  const handoffPath = await saveHandoff(workspace, agentId, mode, prompt);
  await vscode.env.clipboard.writeText(prompt);
  await updateCurrentTask(workspace, task, agentId, mode, taskText);
  await writeHeartbeat();

  const action = await vscode.window.showInformationMessage(
    `Copied ${roster.agents[agentId].display_name} handoff.`,
    'Open Handoff',
    'Open Task'
  );

  if (action === 'Open Handoff') {
    await openFile(handoffPath);
  } else if (action === 'Open Task') {
    await openCurrentTaskFile();
  }
}

function buildPrompt(
  role: AgentProfile,
  agentId: AgentId,
  mode: Mode,
  taskText: string,
  task: CurrentTask,
  snapshot: WorkspaceSnapshot
): string {
  const selectedTextBlock = snapshot.selectedText
    ? `\nSelected text:\n\`\`\`\n${snapshot.selectedText}\n\`\`\`\n`
    : '';

  return `You are ${role.display_name} in the Quick Agent Shifting workflow.

Role: ${agentId}
Mode: ${mode}
Tool family: ${role.tool_family}
Brain power: ${role.brain_power}
Speed: ${role.speed}
Mission: ${role.mission}
Output style: ${role.output_style}

Workspace:
- Name: ${snapshot.workspaceName}
- Path: ${snapshot.workspacePath}
- Branch: ${snapshot.branch}
- Active file: ${snapshot.activeFile ?? 'none'}
- Dirty files: ${snapshot.dirtyFiles.length ? snapshot.dirtyFiles.join(', ') : 'none'}
- Open files: ${snapshot.openFiles.length ? snapshot.openFiles.join(', ') : 'none'}

Current task:
- Title: ${task.title || 'not set'}
- Goal: ${task.goal || 'not set'}
- Status: ${task.status || 'not set'}
- Current role: ${task.currentRole || 'not set'}
- Constraints: ${task.constraints || 'none'}
- Verification: ${task.verification || 'none'}
- Remaining work: ${task.remainingWork || 'none'}

Before starting:
- Read AGENTS.md and CLAUDE.md if present in the workspace or hub.
- Inspect the live repo/files before making claims.
- Keep the work scoped to the task below.
- End with the handoff contract from CLAUDE.md.

Task:
${taskText}${selectedTextBlock}
Handoff contract:
## Handoff
Role completed: <role>
Goal: <what this pass tried to accomplish>
Changed files: <files or none>
Verification: <commands/checks run>
Findings or risks: <important issues>
Next role: <sol|terra|fable|sonnet|opus|codex>
Next action: <exact prompt/action for the next model>
`;
}

async function collectWorkspaceSnapshot(workspace: vscode.WorkspaceFolder): Promise<WorkspaceSnapshot> {
  const workspacePath = workspace.uri.fsPath;
  const activeEditor = vscode.window.activeTextEditor;
  const activeFile = activeEditor ? relativePath(workspacePath, activeEditor.document.uri.fsPath) : null;
  const openFiles = vscode.workspace.textDocuments
    .filter((doc) => doc.uri.scheme === 'file' && doc.uri.fsPath.startsWith(workspacePath))
    .map((doc) => relativePath(workspacePath, doc.uri.fsPath));
  const dirtyFiles = vscode.workspace.textDocuments
    .filter((doc) => doc.isDirty && doc.uri.scheme === 'file' && doc.uri.fsPath.startsWith(workspacePath))
    .map((doc) => relativePath(workspacePath, doc.uri.fsPath));
  const selectedText = activeEditor ? activeEditor.document.getText(activeEditor.selection).trim() : '';
  const branch = await getGitBranch(workspacePath);

  return {
    sessionId: sessionIdFor(workspacePath),
    workspaceName: workspace.name,
    workspacePath,
    branch,
    activeFile,
    openFiles: Array.from(new Set(openFiles)).sort(),
    dirtyFiles: Array.from(new Set(dirtyFiles)).sort(),
    selectedText,
    lastSeen: new Date().toISOString()
  };
}

function scheduleHeartbeat() {
  if (heartbeatDebounceTimer) {
    clearTimeout(heartbeatDebounceTimer);
  }
  heartbeatDebounceTimer = setTimeout(() => void writeHeartbeat(), 1000);
}

async function writeHeartbeat() {
  const workspace = getPrimaryWorkspace();
  if (!workspace) {
    return;
  }

  try {
    const hubPath = getHubPath();
    const sessionsDir = path.join(hubPath, 'state', 'sessions');
    const snapshot = await collectWorkspaceSnapshot(workspace);
    await fs.mkdir(sessionsDir, { recursive: true });
    await fs.writeFile(path.join(sessionsDir, `${snapshot.sessionId}.json`), JSON.stringify(snapshot, null, 2));
    statusBar.text = `$(git-compare) Shift: ${workspace.name}`;
  } catch (error) {
    statusBar.text = '$(warning) Shift';
    console.warn('Quick Agent Shifting heartbeat failed', error);
  }
}

async function loadRoster(): Promise<Roster> {
  const rosterPath = path.join(getHubPath(), 'agents', 'roster.json');
  const raw = await fs.readFile(rosterPath, 'utf8');
  return JSON.parse(raw) as Roster;
}

async function readCurrentTask(workspace: vscode.WorkspaceFolder): Promise<CurrentTask> {
  const taskPath = getWorkspaceTaskPath(workspace);
  try {
    return JSON.parse(await fs.readFile(taskPath, 'utf8')) as CurrentTask;
  } catch {
    return {};
  }
}

async function updateCurrentTask(
  workspace: vscode.WorkspaceFolder,
  existing: CurrentTask,
  agentId: AgentId,
  mode: Mode,
  taskText: string
) {
  const taskPath = getWorkspaceTaskPath(workspace);
  const nextTask: CurrentTask = {
    ...existing,
    title: existing.title || taskText,
    goal: taskText,
    status: mode,
    currentRole: agentId
  };

  await fs.mkdir(path.dirname(taskPath), { recursive: true });
  await fs.writeFile(taskPath, JSON.stringify(nextTask, null, 2));
}

async function saveHandoff(workspace: vscode.WorkspaceFolder, agentId: AgentId, mode: Mode, prompt: string): Promise<string> {
  const handoffDir = path.join(workspace.uri.fsPath, '.shift', 'handoffs');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const handoffPath = path.join(handoffDir, `${stamp}-${agentId}-${mode}.md`);
  await fs.mkdir(handoffDir, { recursive: true });
  await fs.writeFile(handoffPath, prompt, 'utf8');
  return handoffPath;
}

async function openCurrentTaskFile() {
  const workspace = getPrimaryWorkspace();
  if (!workspace) {
    return;
  }

  await fs.mkdir(path.join(workspace.uri.fsPath, '.shift'), { recursive: true });
  const taskPath = getWorkspaceTaskPath(workspace);
  try {
    await fs.access(taskPath);
  } catch {
    await fs.writeFile(taskPath, JSON.stringify({ title: '', goal: '', status: 'intake' }, null, 2));
  }
  await openFile(taskPath);
}

async function openSessionsFolder() {
  const sessionsPath = path.join(getHubPath(), 'state', 'sessions');
  await fs.mkdir(sessionsPath, { recursive: true });
  await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(sessionsPath));
}

async function openFile(filePath: string) {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
  await vscode.window.showTextDocument(doc, { preview: false });
}

function getPrimaryWorkspace(): vscode.WorkspaceFolder | undefined {
  const activeEditor = vscode.window.activeTextEditor;
  if (activeEditor) {
    return vscode.workspace.getWorkspaceFolder(activeEditor.document.uri);
  }
  return vscode.workspace.workspaceFolders?.[0];
}

function getWorkspaceTaskPath(workspace: vscode.WorkspaceFolder): string {
  return path.join(workspace.uri.fsPath, '.shift', 'current-task.json');
}

function getHubPath(): string {
  return getConfig().get<string>('hubPath') || 'O:\\Projects\\Personal\\Quick agent shifting';
}

function getConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('quickAgentShift');
}

function sessionIdFor(workspacePath: string): string {
  return crypto.createHash('sha1').update(workspacePath.toLowerCase()).digest('hex').slice(0, 12);
}

function relativePath(root: string, filePath: string): string {
  const relative = path.relative(root, filePath);
  return relative && !relative.startsWith('..') ? relative : filePath;
}

async function getGitBranch(cwd: string): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd }, (error, stdout) => {
      if (error) {
        resolve('unknown');
        return;
      }
      resolve(stdout.trim() || 'unknown');
    });
  });
}