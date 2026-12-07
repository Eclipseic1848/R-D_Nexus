import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog } from '../../server/ontology/catalog.mjs';
import { buildOntologyGraph } from '../../src/ontology/ontologyGraphModel.ts';

test('模型图覆盖完整类型目录，并分别索引继承和对象关系', () => {
  const graph = buildOntologyGraph(catalog);
  assert.equal(graph.nodes.length, 160);
  assert.equal(graph.groups.length, 12);
  assert.equal(new Set(graph.groups.flatMap(group => group.members)).size, 160);
  assert.equal(graph.groups.find(group => group.id === 'Core').members.length, 12);
  assert.equal(graph.byId.get('Entity').parent, 'owl:Thing');
  assert.ok(!graph.byId.has('owl:Thing'));
  assert.equal(graph.edges.filter(edge => edge.kind === 'inheritance').length, 159);
  const relations = graph.edges.filter(edge => edge.kind === 'relation');
  assert.equal(new Set(relations.map(edge => edge.relation)).size, 189);
  assert.equal(relations.length, 332);
  assert.equal(new Set(graph.edges.map(edge => edge.id)).size, graph.edges.length);
  assert.equal(relations.filter(edge => edge.source === edge.target).length, 15);
  const byEndpoints = Map.groupBy(relations, edge => edge.source + '/' + edge.target);
  assert.equal([...byEndpoints.values()].filter(edges => edges.length > 1).length, 10);
  assert.ok(graph.outgoing.get('Task').some(edge => edge.target === 'Project' && edge.relation === 'taskInProject'));
  assert.ok(graph.incoming.get('Project').some(edge => edge.source === 'Task' && edge.relation === 'taskInProject'));
  const forward = graph.outgoing.get('ProductVersion').find(edge => edge.relation === 'versionOf');
  const backward = graph.outgoing.get(forward.target).find(edge => edge.relation === catalog.relations[forward.relation].inverse);
  assert.equal(backward.target, forward.source);
  for (const pair of graph.groupEdges) {
    assert.notEqual(pair.source, pair.target);
    assert.deepEqual(pair.relationIds, [...new Set(pair.edges.map(edge => edge.relation))]);
    assert.ok(pair.edges.every(edge => graph.byId.get(edge.source).group === pair.source && graph.byId.get(edge.target).group === pair.target));
  }
  assert.ok(graph.groupEdges.some(pair => pair.edges.length > pair.relationIds.length));
});

test('多端点关系共享同一字段约束，场景保留继承后具体使用的类型', () => {
  const graph = buildOntologyGraph(catalog);
  const plans = graph.edges.filter(edge => edge.relation === 'plansFor');
  assert.equal(plans.length, 12);
  assert.equal(new Set(plans.map(edge => edge.source)).size, 3);
  assert.equal(new Set(plans.map(edge => edge.target)).size, 4);
  assert.equal(catalog.relations[plans[0].relation].count, '1..*');
  assert.equal(graph.sceneEdges.size, 9);
  const sceneEdges = [...graph.sceneEdges.values()].flat();
  assert.equal(sceneEdges.length, 99);
  assert.equal(sceneEdges.filter(edge => edge.specialized).length, 23);
  const deployment = graph.sceneEdges.get('implementation').find(edge => edge.source === 'DeploymentActivity' && edge.relation === 'taskInProject');
  assert.equal(deployment.target, 'Project');
  assert.equal(deployment.specialized, true);
  assert.deepEqual(catalog.relations[deployment.relation].from, ['Task']);
});

test('变动目录仍完整建索引，场景不展示缺失或不兼容端点', () => {
  const small = {
    ...catalog,
    groups: [{ id: 'D04', name: '项目与交付', members: ['Task'] }],
    classes: {
      Task: catalog.classes.Task,
      NewTask: { id: 'NewTask', name: '新增任务类型', parent: 'Task', group: '项目与交付', definition: '' },
      Project: { ...catalog.classes.Project, group: '新领域' },
    },
    relations: { taskInProject: catalog.relations.taskInProject, parentTask: catalog.relations.parentTask },
    scenes: [{ id: 'project', name: '任务进入项目', description: '', edges: [
      ['NewTask', 'taskInProject', 'Project'],
      ['Project', 'taskInProject', 'Task'],
      ['Unknown', 'parentTask', 'Task'],
    ] }],
  };
  const graph = buildOntologyGraph(small);
  assert.equal(graph.nodes.length, 3);
  assert.deepEqual(graph.groups.map(group => [group.id, group.members]), [
    ['D04', ['Task', 'NewTask']], ['新领域', ['Project']],
  ]);
  assert.equal(graph.edges.length, 3);
  assert.deepEqual(graph.sceneEdges.get('project').map(edge => edge.source), ['NewTask']);
});
