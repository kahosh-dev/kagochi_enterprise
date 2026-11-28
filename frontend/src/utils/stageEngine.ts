/** Frontend and backend share a single stage & eligibility engine. */
export {
  computePoultryStage,
  computeCattleStage,
  classifyPoultryType,
  canBatchRecordEggs,
  canBatchRecordMeat,
  canAnimalRecordMilk,
  canAnimalRecordCalving,
  type PoultryType,
  type PoultryStage,
  type PoultryStageResult,
  type CattleStage,
  type CattleStageResult,
} from "../../../backend/src/stageEngine.ts";
