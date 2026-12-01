# P2P Manager

P2P Manager manages product catalog records, production costing, multi-channel sales tracking, and inventory movements for an apparel manufacturing business selling across online marketplaces and direct chat.

## Language

### Catalog & Identity

**Product Code**:
A leading numeric identifier (such as `3941`, `3839`, or `3734`) that identifies the same apparel design and size across every sales channel.
_Avoid_: Item ID, Model Number, Code ID

**Pattern**:
The fabric print or finish applied to a Product Code (such as `ช้าง`, `ริ้ว`, `ดอก`, `พื้น`, or `(none)` when no print suffix exists), which determines production cost.
_Avoid_: Print, Design Variant, Fabric Type

**Product**:
A distinct sellable design identified by the pair `(Product Code, Pattern)` that carries a shared Unit Cost and Catalog Sale Price across all colors.
_Avoid_: Master Item, Style, Design

**Color**:
A standardized canonical color name (such as `ขาว`, `ดำ`, `น้ำตาล`, `แดง`, `น้ำเงิน`, `ฟ้า`, or `เขียว`) assigned to a garment variant.
_Avoid_: Shade, Variation, Option

**Stock SKU**:
The atomic inventory unit identified by `(Product Code, Pattern, Color)`, representing a physically distinct pile of goods tracked for stock and photographed per color.
_Avoid_: Variant, Inventory Item, Barcode

**Unit Cost**:
The per-garment production cost in THB belonging to a Product, independent of Color.
_Avoid_: Purchase Price, Cost Price, Manufacturing Fee

**Catalog Sale Price**:
The reference retail selling price in THB configured for a Product in the catalog.
_Avoid_: Listing Price, Gross Price, Net Price

---

### Sales & Channels

**Channel**:
A sales storefront or source where customer orders originate, currently `Shopee`, `TikTok`, or `Facebook` (with `Lazada` planned for later).
_Avoid_: Platform, Marketplace, Store

**Seller SKU**:
The raw merchant SKU text recorded on a marketplace order line before normalization into a Product Code and Pattern.
_Avoid_: Merchant Code, Raw SKU, Platform SKU

**Sale Line**:
A single order item record imported from a Channel, holding raw SKU and variation text, ordered quantity, returned quantity, cancellation state, and resolved Product or Stock SKU links.
_Avoid_: Order Row, Transaction, Line Item

**Net Units Sold**:
The effective number of units kept by the customer for a Sale Line: zero when the order status is `ยกเลิกแล้ว`, otherwise `max(quantity - returned_qty, 0)`.
_Avoid_: Shipped Units, Sold Quantity, Order Count

**COGS**:
Cost of Goods Sold, calculated as `Net Units Sold × Unit Cost` for each Product and summed across a period or Channel.
_Avoid_: Total Expense, Production Spend

**Estimated Revenue**:
An indicative sales value calculated as `Net Units Sold × Catalog Sale Price`, used as a reference alongside COGS without deducting marketplace fees or discounts.
_Avoid_: Net Revenue, Payout, Gross Profit

**Import Batch**:
A single file-import event for a marketplace Channel, tagged with a reporting period and whether its matched lines deduct inventory.
_Avoid_: Upload Job, Sync Run, Import Log

---

### Matching & Data Quality

**Needs Attention**:
An unresolved state for a Sale Line that cannot be fully matched automatically—either missing a Product Code, lacking a Product or Unit Cost, or carrying an unrecognized Color—so nothing is silently dropped.
_Avoid_: Error Queue, Unmatched List, Exceptions

**SKU Alias**:
A remembered mapping rule linking a raw Seller SKU or product title to a canonical Product so future imports resolve automatically.
_Avoid_: SKU Override, Manual Link

**Color Alias**:
A remembered mapping rule linking raw variation text (such as `แดง, อก 40` or `ฟ้าอ่อน`) to a canonical Color.
_Avoid_: Variation Map, Color Synonym

---

### Inventory & Movements

**Stock Movement**:
An append-only inventory event recorded against a Stock SKU with a positive quantity, a Movement Type, an optional Channel, and an occurrence timestamp.
_Avoid_: Stock Edit, Inventory Snapshot, Balance Adjustment

**Movement Type**:
The signed classification of a Stock Movement: `ยกมา` (+1 opening count), `ผลิต` (+1 produced into stock), `ขาย` (-1 sold out), `คืน` (+1 customer return), `ปรับเพิ่ม` (+1 positive adjustment), or `ปรับลด` (-1 negative adjustment).
_Avoid_: Transaction Type, Reason Code

**Opening Balance**:
A `ยกมา` Stock Movement representing a physical stock count on a chosen go-live or stock-take date, serving as the baseline for subsequent stock calculations.
_Avoid_: Initial Stock, Starting Quantity

**Current Stock**:
The derived on-hand quantity for a Stock SKU, computed from its latest Opening Balance plus all subsequent Stock Movements and stock-affecting Sale Lines rather than stored as a mutable number.
_Avoid_: Running Balance, Available Stock, On-Hand Count
