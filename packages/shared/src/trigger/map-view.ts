// 地图级 MapView：把 MapFullData 投影成 11 个域 resolver 需要的只读视图。
import type { MapFullData } from '../types.js';
import type { DomainOption, MapView } from './domains.js';
import type { ComponentNode, TriggerDefV4 } from './model.js';
import { expandTriggerEntries } from './macro/expand-triggers.js';
import { isMacroInstance } from './serialize.js';
import { statePathOptions } from './state-paths.js';
import { walkComponent } from './validate/context.js';

const BUILTIN_TERRAINS: Array<[number, string]> = [
  [0, '平原'],
  [1, '据点'],
  [3, '海洋'],
  [4, '山地'],
  [5, '虚空'],
];

export interface TriggerMapContext {
  mapView: MapView;
  triggerIds: string[];
  textIds: string[];
  varIds: string[];
}

function collectDeclarations(triggers: readonly TriggerDefV4[]): {
  textIds: string[];
  varIds: string[];
  cids: string[];
} {
  const textIds = new Set<string>();
  const varIds = new Set<string>();
  const cids = new Set<string>();

  const visit = (node: ComponentNode): void => {
    if (isMacroInstance(node)) return;
    if (node.cid) cids.add(node.cid);
    if (node.op === 'show_text' || node.op === 'show_choice_text') {
      const id = node.params.text_id;
      if (id?.kind === 'literal' && typeof id.value === 'string') textIds.add(id.value);
    }
    if (node.op === 'declare') {
      const id = node.params.var_id;
      if (id?.kind === 'literal' && typeof id.value === 'string') varIds.add(id.value);
    }
  };

  for (const trigger of triggers) {
    walkComponent(trigger.when, '', (node) => visit(node));
    trigger.effects.forEach((effect) => walkComponent(effect, '', (node) => visit(node)));
    for (const entry of trigger.components ?? []) {
      cids.add(entry.cid);
      walkComponent(entry.node, '', (node) => visit(node));
    }
  }

  return {
    textIds: [...textIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    varIds: [...varIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    cids: [...cids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  };
}

export function buildTriggerMapView(map: MapFullData): TriggerMapContext {
  // 组合实例先展平：id / 文本 / 变量域都使用展开后的完整 id。
  const triggers = expandTriggerEntries(map.triggers ?? [], map.macros ?? []).triggers;
  const declared = collectDeclarations(triggers);
  const libraryCids = (map.value_library ?? []).map((entry) => entry.cid);
  const cids = [...new Set([...declared.cids, ...libraryCids])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const seats = [...map.player_list].sort((a, b) => a.seat - b.seat);
  const teams = [...new Set(seats.map((player) => player.team))].sort((a, b) => a - b);
  const flags = [...new Set(seats.map((player) => player.flag))].sort((a, b) => a - b);
  const customTerrains = (map.terrain_refs ?? []).map((ref) => ref.slot);
  const terrainEntries: Array<[number, string]> = [
    ...BUILTIN_TERRAINS,
    ...customTerrains.map((slot): [number, string] => [slot, `自定义地形 ${slot}`]),
  ];
  const total = map.row * map.column;

  const mapView: MapView = {
    seats: () =>
      seats.map((player) => ({
        value: player.seat,
        label: `P${player.seat} ${player.name}`,
      })),
    teams: () => teams.map((team) => ({ value: team, label: `队 ${team}` })),
    flags: () => flags.map((flag) => ({ value: flag, label: `旗帜 ${flag}` })),
    terrains: () => terrainEntries.map(([value, label]) => ({ value, label })),
    tiles: () => {
      const options: DomainOption[] = [];
      for (let tile = 0; tile < total; tile += 1) {
        const terrain = map.battlefield[tile]?.[0] ?? 0;
        const label = terrainEntries.find(([value]) => value === terrain)?.[1] ?? String(terrain);
        options.push({
          value: tile,
          label: `(${tile % map.column}, ${Math.floor(tile / map.column)}) ${label}`,
        });
      }
      return options;
    },
    triggers: () => triggers.map((trigger) => ({ value: trigger.id, label: trigger.id })),
    texts: () => declared.textIds.map((id) => ({ value: id, label: id })),
    vars: () => declared.varIds.map((id) => ({ value: id, label: id })),
    valueCids: () => cids.map((cid) => ({ value: cid, label: cid })),
    paths: () => statePathOptions(),
    geometry: () => ({ rows: map.row, columns: map.column, cylindrical: map.cylindrical_map === true }),
    containsTile: (tile) => Number.isInteger(tile) && tile >= 0 && tile < total,
  };

  return {
    mapView,
    triggerIds: triggers.map((trigger) => trigger.id),
    textIds: declared.textIds,
    varIds: declared.varIds,
  };
}
