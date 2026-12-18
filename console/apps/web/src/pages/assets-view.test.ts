import { describe, expect, it } from 'vitest';
import { assetTabFromSearch, ASSET_TABS } from './assets-view';

describe('assetTabFromSearch', () => {
  it('parses known tabs', () => {
    expect(assetTabFromSearch('versions')).toBe('versions');
    expect(assetTabFromSearch('platforms')).toBe('platforms');
    expect(assetTabFromSearch('registry')).toBe('registry');
  });

  it('defaults missing or unknown tab to versions', () => {
    expect(assetTabFromSearch(null)).toBe('versions');
    expect(assetTabFromSearch('')).toBe('versions');
    expect(assetTabFromSearch('bogus')).toBe('versions');
  });

  it('exposes exactly the three asset slices in nav order', () => {
    expect(ASSET_TABS.map((t) => t.id)).toEqual(['versions', 'platforms', 'registry', 'files']);
  });
});
