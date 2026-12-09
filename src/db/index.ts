export { createTauriDbClient, dbClient } from './client';
export type { DbClient } from './client';

export type * from './types';

export {
  addChannel,
  addColor,
  addPattern,
  createProduct,
  createStockSku,
  deleteChannel,
  deleteColor,
  deletePattern,
  getProductByCodePattern,
  getProductById,
  getStockSkuById,
  getStockSkuByProductAndColor,
  listChannels,
  listColors,
  listPatterns,
  listProducts,
  listStockSkus,
  listStockSkusWithProduct,
  setProductStatus,
  updateProduct,
  updateStockSku,
} from './catalogRepo';

export {
  deleteSkuAlias,
  listSkuAliases,
  upsertSkuAlias,
} from './aliasRepo';

export {
  assignSaleLineStockSku,
  deleteImportBatch,
  listImportBatches,
  listNeedsAttentionLines,
  listSaleLinesByBatch,
  listUnresolvedSaleLinesForReMatch,
  syncUnitCostSnapshotsForProduct,
} from './salesRepo';

export {
  listCurrentStock,
  listManualMovements,
  listStockLedger,
  recordStockMovement,
  voidStockMovement,
} from './stockRepo';

export { getDashboardSummary } from './dashboardRepo';
