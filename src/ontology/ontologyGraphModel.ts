import { isA } from '../api/api.js';
import { businessModules } from '../management/management.js';

type CatalogClass = { id: string; name: string; group: string; parent?: string; definition: string };
type CatalogField = { id: string; name: string; from: string[]; count: string; definition?: string; rule?: string };
export type CatalogRelation = CatalogField & { to: string[]; traits: string; inverse: string };
type CatalogAttribute = CatalogField & { type: string };
type CatalogRule = { id: string; name: string; subjects: string[]; definition: string };
type CatalogFieldSchema = { minItems?: number; minimum?: number; maximum?: number; pattern?: string };
export type CatalogScene = {
  id: string;
  name: string;
  description: string;
  edges: [source: string, relation: string, target: string][];
  layout?: { nodes: { id: string; x: number; y: number; w: number; h: number }[] };
};

export type OntologyCatalog = {
  sourceVersion: string;
  groups: { id: string; name: string; members: string[] }[];
  classes: Record<string, CatalogClass>;
  relations: Record<string, CatalogRelation>;
  attributes: Record<string, CatalogAttribute>;
  effectiveSlots: Record<string, string[]>;
  rules: CatalogRule[];
  scenes: CatalogScene[];
  schema: { $defs: Record<string, { required?: string[]; properties: Record<string, CatalogFieldSchema> }> };
};

export type GraphNode = { id: string; label: string; group: string; parent?: string; definition: string };
export type GraphGroup = { id: string; label: string; members: string[] };
export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  kind: 'inheritance' | 'relation';
  label: string;
  relation?: string;
  specialized?: boolean;
};
export type GraphGroupEdge = { id: string; source: string; target: string; label: string; relationIds: string[]; edges: GraphEdge[] };

function relationEdge(source: string, relation: CatalogRelation, target: string): GraphEdge {
  const id = [source, relation.id, target].map(encodeURIComponent).join('/');
  return { id: 'relation/' + id, source, target, kind: 'relation', relation: relation.id, label: relation.name };
}

export function buildOntologyGraph(catalog: OntologyCatalog) {
  const moduleLabels: Record<string, { label: string }> = businessModules;
  const groups: GraphGroup[] = catalog.groups.map(({ id, name }) => ({ id, label: moduleLabels[id]?.label || name, members: [] }));
  const groupsById = new Map(groups.map(group => [group.id, group]));
  const groupNames = new Map(catalog.groups.map(group => [group.name, group.id]));
  const membership = new Map(catalog.groups.flatMap(group => group.members.map(id => [id, group.id] as const)));
  const nodes = Object.values(catalog.classes).map(({ id, name, group, parent, definition }): GraphNode => {
    const groupId = membership.get(id) || groupNames.get(group) || group;
    let entry = groupsById.get(groupId);
    if (!entry) {
      entry = { id: groupId, label: groupId === 'Core' ? '基础对象' : group, members: [] };
      groupsById.set(groupId, entry);
      groups.push(entry);
    }
    entry.members.push(id);
    return { id, label: name, group: groupId, parent, definition };
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const incoming = new Map(nodes.map(node => [node.id, [] as GraphEdge[]]));
  const outgoing = new Map(nodes.map(node => [node.id, [] as GraphEdge[]]));
  const edges: GraphEdge[] = [];
  const groupsByPair = new Map<string, { source: string; target: string; relations: Set<string>; edges: GraphEdge[] }>();
  function append(edge: GraphEdge) {
    edges.push(edge);
    outgoing.get(edge.source)?.push(edge);
    incoming.get(edge.target)?.push(edge);
  }
  for (const { id: source, parent: target } of nodes) {
    if (target && byId.has(target)) append({ id: 'inheritance/' + encodeURIComponent(source), source, target, kind: 'inheritance', label: '是一种' });
  }
  for (const relation of Object.values(catalog.relations)) {
    for (const source of new Set(relation.from)) {
      const sourceGroup = byId.get(source)?.group;
      if (!sourceGroup) continue;
      for (const target of new Set(relation.to)) {
        const targetGroup = byId.get(target)?.group;
        if (!targetGroup) continue;
        const edge = relationEdge(source, relation, target);
        append(edge);
        if (sourceGroup === targetGroup) continue;
        const key = [sourceGroup, targetGroup].map(encodeURIComponent).join('/');
        let group = groupsByPair.get(key);
        if (!group) {
          group = { source: sourceGroup, target: targetGroup, relations: new Set(), edges: [] };
          groupsByPair.set(key, group);
        }
        group.relations.add(relation.id);
        group.edges.push(edge);
      }
    }
  }
  const groupEdges = Array.from(groupsByPair, ([id, { source, target, relations, edges }]): GraphGroupEdge => ({
    id: 'group/' + id, source, target, label: relations.size + ' 种关系', relationIds: [...relations], edges,
  }));
  const sceneEdges = new Map(catalog.scenes.map(scene => [scene.id, scene.edges.flatMap(([source, relationId, target]) => {
    const relation = catalog.relations[relationId];
    if (!relation || !byId.has(source) || !byId.has(target)
      || !relation.from.some(type => isA(catalog, source, type))
      || !relation.to.some(type => isA(catalog, target, type))) return [];
    const edge = relationEdge(source, relation, target);
    return [{ ...edge, specialized: !relation.from.includes(source) || !relation.to.includes(target) }];
  })]));
  return { nodes, groups, edges, byId, incoming, outgoing, groupEdges, scenes: catalog.scenes, sceneEdges };
}
