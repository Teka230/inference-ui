import { AgentUniverse, ScriptedAgentAdapter } from '../src/universe.ts';

const universe = new AgentUniverse();
const human = { kind: 'user' as const, id: 'human' };
const agent = { kind: 'agent' as const, id: 'comparison-agent' };
const workspace = universe.createWorkspace({ id: 'demo-workspace', title: 'Comparison', goal: 'Compare two approaches', actor: human });
const left = universe.createBranch(workspace.id, { id: 'left', name: 'Approach A', actor: human });
universe.createBranch(workspace.id, { id: 'right', name: 'Approach B', actor: human });
const adapter = new ScriptedAgentAdapter();
const proposal = adapter.proposeComparison(universe, workspace.id, left.id, agent);
console.log('Agent output:', proposal.status, proposal.evidence);
const proposalId = (proposal.value as { id: string }).id;
const surface = universe.approveSurfaceProposal(proposalId, human);
console.log('Human-approved surface:', surface.status, surface.evidence, (surface.value as { id: string }).id);
console.log('Replay graph revision:', universe.replay(workspace.id).revision);
