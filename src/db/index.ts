export { createTauriDbClient, dbClient } from './client';
export type { DbClient } from './client';

export type * from './types';

export {
  addChannel,
  addColor,
  addPattern,
  createProduct,
  createStockSku,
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
  deleteColorAlias,
  deleteSkuAlias,
  listColorAliases,
  listSkuAliases,
  upsertColorAlias,
  upsertSkuAlias,
} from './aliasRepo';

export {
  assignSaleLineColor,
  assignSaleLineProduct,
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
  listUnallocatedColorWarnings,
  recordStockMovement,
  voidStockMovement,
} from './stockRepo';

export { getDashboardSummary } from './dashboardRepo';
