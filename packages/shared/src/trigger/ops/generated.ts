// 由 scripts/gen-op-index.mjs 自动生成，请勿手改。
import type { ComponentDef } from '../model.js';
import andCondition from './condition/and.js';
import orCondition from './condition/or.js';
import notCondition from './condition/not.js';
import ifCondition from './condition/if.js';
import tileOwnerChanged from './condition/tile_owner_changed.js';
import forceGone from './condition/force_gone.js';
import stateAssert from './condition/state_assert.js';
import phaseStart from './condition/phase_start.js';
import phaseEnd from './condition/phase_end.js';
import turnStart from './condition/turn_start.js';
import triggerFired from './condition/trigger_fired.js';
import soldierEnter from './condition/soldier_enter.js';
import soldierLeave from './condition/soldier_leave.js';
import spawnSoldier from './effect/spawn_soldier.js';
import updateSoldier from './effect/update_soldier.js';
import removeSoldier from './effect/remove_soldier.js';
import setTerrain from './effect/set_terrain.js';
import updateForce from './effect/update_force.js';
import clearForce from './effect/clear_force.js';
import transferControl from './effect/transfer_control.js';
import setTurnOrder from './effect/set_turn_order.js';
import setFog from './effect/set_fog.js';
import setTileFog from './effect/set_tile_fog.js';
import showText from './effect/show_text.js';
import showChoiceText from './effect/show_choice_text.js';
import hideText from './effect/hide_text.js';
import declareVar from './effect/declare.js';
import changeVar from './effect/change.js';
import endGame from './effect/end_game.js';
import insertMoveIntent from './effect/insert_move_intent.js';
import insertAttackIntent from './effect/insert_attack_intent.js';
import insertAddPointIntent from './effect/insert_add_point_intent.js';
import ifEffect from './effect/if.js';
import stateValue from './value/state_value.js';
import variableValue from './value/variable_value.js';
import conditionValue from './value/condition_value.js';
import listValue from './value/list_value.js';
import currentPlayer from './value/current_player.js';
import nextAfterPlayer from './value/next_after_player.js';
import asValueComponents from './value/as.js';
import refValue from './value/ref_value.js';
import anyValue from './value/any_value.js';
import relativeTileValue from './value/relative_tile.js';
import selfTile from './value/self_tile.js';

export const BUILTIN_COMPONENTS: readonly ComponentDef[] = [
  andCondition,
  orCondition,
  notCondition,
  ifCondition,
  tileOwnerChanged,
  forceGone,
  stateAssert,
  phaseStart,
  phaseEnd,
  turnStart,
  triggerFired,
  soldierEnter,
  soldierLeave,
  spawnSoldier,
  updateSoldier,
  removeSoldier,
  setTerrain,
  updateForce,
  clearForce,
  transferControl,
  setTurnOrder,
  setFog,
  setTileFog,
  showText,
  showChoiceText,
  hideText,
  declareVar,
  changeVar,
  endGame,
  insertMoveIntent,
  insertAttackIntent,
  insertAddPointIntent,
  ifEffect,
  stateValue,
  variableValue,
  conditionValue,
  listValue,
  currentPlayer,
  nextAfterPlayer,
  ...asValueComponents,
  refValue,
  anyValue,
  relativeTileValue,
  selfTile,
];
