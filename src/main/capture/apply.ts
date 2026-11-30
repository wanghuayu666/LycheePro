/** 兼容路径：增量应用已统一到消息显示引擎（src/engine/core/apply.ts），这里只转出，供解析器单测沿用旧路径 */
export { applyDeltas, applyFinal, mergeNode as mergeBlock, assetOf } from '../../engine/core/apply'
