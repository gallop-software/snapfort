import type { WorldServer } from "../serverDoors";
import { openWar, warAccess, warBlocks, warJoined, warLeft, warPasses, warPlayed, warMayChange, warMayPlace, warMessage, warPlaced, warSolids } from "./armies";

/**
 * What SnapWars does on the server beyond the shared rules: the war. There are
 * an army for each colour someone plays, and the computer's, pink, while anyone
 * plays (sim.ts is the rules, armies.ts runs them in the room and tells each
 * page what its general can see, ai.ts is the computer). Pieces
 * cost lithium here and belong to the place they were built for, nothing is
 * built into a building or a field, and nobody builds a siege engine.
 */
export const server: WorldServer = {
  open(room) {
    return openWar(room);
  },
  joined(room, playerId) {
    warJoined(room, playerId);
  },
  ownNews: true,
  played(room, playerId, back) {
    warPlayed(room, playerId, back);
  },
  inNobodysWay(room, playerId) {
    return warPasses(room, playerId);
  },
  access(room, playerId) {
    warAccess(room, playerId);
  },
  left(room, playerId) {
    warLeft(room, playerId);
  },
  message(room, playerId, data) {
    warMessage(room, playerId, data);
  },
  mayPlace(room, playerId, piece) {
    return warMayPlace(room, playerId, piece);
  },
  placed(room, playerId, pieces) {
    warPlaced(room, playerId, pieces);
  },
  mayChange(room, playerId, piece) {
    return warMayChange(room, playerId, piece);
  },
  solids(room) {
    return warSolids(room);
  },
  blocks(room, piece) {
    return warBlocks(room, piece);
  },
};
