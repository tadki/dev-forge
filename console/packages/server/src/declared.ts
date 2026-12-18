import type { Asset } from '@forge/schema';

/**
 * ADR-0011：declared 是唯一归属标签——盖章路径唯一 = registry.d（overlay 命中盖
 * payload.registry = { declared: true, declaredBy }）；未命中 = 未声明 = 外部，无中间态。
 * provenance 双标签已退役，归属判定一律走本函数。
 */
export function isDeclared(a: Asset): boolean {
  return (a.payload as { registry?: { declared?: boolean } }).registry?.declared === true;
}
