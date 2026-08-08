import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api/auth"
import { applyPropertyFilters } from "@/lib/api/filters"

/**
 * GET /api/map/properties?bbox=minLng,minLat,maxLng,maxLat
 *
 * GeoJSON for the map, bbox-filtered and hard-capped at 2,000 features.
 *
 * The cap is not a nicety: 68,871 points is roughly 8MB of GeoJSON and will
 * stall the main thread on parse. Clustering happens client-side in MapLibre,
 * so the server's job is to return the densest useful slice of the viewport and
 * say honestly when it truncated.
 *
 * Ordered by building_sqft so a truncated response shows the biggest roofs
 * rather than an arbitrary 2,000.
 */
const MAX_FEATURES = 2000

export const GET = withAuth(async ({ admin }, req) => {
  const url = new URL(req.url)

  let q = admin
    .from("properties")
    .select("id,address,city,property_type,property_subtype,building_sqft,year_built,assessed_value,latitude,longitude", {
      count: "exact",
    })
    .not("latitude", "is", null)
    .not("longitude", "is", null)

  const bbox = url.searchParams.get("bbox")
  if (bbox) {
    const [minLng, minLat, maxLng, maxLat] = bbox.split(",").map(Number)
    if ([minLng, minLat, maxLng, maxLat].every(Number.isFinite)) {
      q = q.gte("longitude", minLng).lte("longitude", maxLng)
           .gte("latitude", minLat).lte("latitude", maxLat)
    }
  }

  q = applyPropertyFilters(q, url)

  const { data, error, count } = await q
    .order("building_sqft", { ascending: false, nullsFirst: false })
    .limit(MAX_FEATURES)
  if (error) throw new Error(error.message)

  const rows = data ?? []
  return NextResponse.json({
    type: "FeatureCollection",
    truncated: (count ?? 0) > rows.length,
    matched: count ?? 0,
    returned: rows.length,
    cap: MAX_FEATURES,
    features: rows.map((p) => ({
      type: "Feature",
      id: p.id,
      geometry: { type: "Point", coordinates: [p.longitude, p.latitude] },
      properties: {
        id: p.id,
        address: p.address,
        city: p.city,
        type: p.property_type,
        subtype: p.property_subtype,
        sqft: p.building_sqft,
        year: p.year_built,
        value: p.assessed_value,
      },
    })),
  })
})
