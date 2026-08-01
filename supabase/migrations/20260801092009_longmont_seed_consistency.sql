-- ============================================================================
-- Make the market seed agree with the override table.
--
-- Longmont resolves to denver via market_city_overrides, but markets.cities
-- still listed it under fort_collins. Resolution was correct; the underlying
-- data contradicted it, so anything reading markets.cities directly — a map
-- layer, a territory export, a future adapter — got the opposite answer.
--
-- zip_prefixes are deliberately unchanged. See the note below.
-- ============================================================================

UPDATE markets
SET cities = array_remove(cities, 'Longmont')
WHERE slug = 'fort_collins';

UPDATE markets
SET cities = array_append(cities, 'Longmont')
WHERE slug = 'denver';

-- ============================================
-- WHY 805 STAYS ON fort_collins
--
-- Longmont was not the reason 805 was there. Of the 11 cities remaining in the
-- fort_collins market, 9 sit in the 805 range — including Fort Collins itself
-- (80521-80528):
--
--   805: Fort Collins, Loveland, Berthoud, Estes Park, Johnstown,
--        Milliken, Timnath, Wellington, Windsor
--   806: Greeley, Evans
--
-- Dropping 805 would strip the market of its namesake city. It stays.
--
-- denver keeps 800-804 and does NOT reclaim 805. Longmont is the only Denver
-- market city in that range and is carried by the override plus its city entry,
-- which is exactly the split this design intends: zip is the coarse last
-- resort, city and override are the precise instruments.
-- ============================================
