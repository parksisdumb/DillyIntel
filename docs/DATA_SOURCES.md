# Parcel & assessor data sources — Front Range

Status as of 2026-08-06. Every endpoint below was probed live; field names are
copied from the running service, not from documentation.

---

## 🔴 THE RULE: class-name rules are NEVER portable across jurisdictions

**Denver `SPECIAL PURPOSE`** = HOA common areas, individual owners, no building
area, $100–$525k. **EXCLUDE.**

**Arapahoe `SPECIAL PURPOSE`** = hospitals, stadiums, medical office buildings,
auto dealerships — including a **$255,000,000 HealthONE campus** and the Denver
Broncos facility at $93M. 1,647 of 1,763 carry improvements; 1,159 exceed $1M.
**INCLUDE.**

Same label. Opposite meaning. One county apart.

Reusing Denver's rule in Arapahoe would have silently discarded the most
valuable commercial roofs in the county — including HealthONE, an account
already in the seed set.

**Every county's class vocabulary must be sampled independently before writing
a filter.** Read actual records — owner names, situs addresses, values — not
just the value list. A distribution tells you what labels exist; only samples
tell you what they mean.

---

## ⚠️ Verify the county before trusting a schema

An ArcGIS Online search for "Douglas County Colorado parcels" returns a
**Douglas County, NEBRASKA** layer as its top hit. It was briefly adopted as
Douglas County's source. The endpoint is deliberately not recorded here so it
cannot be pasted into a config by mistake.

It was convincing: 216,783 parcels (right order of magnitude), and a schema
*better* than any Colorado county — owner name, building sqft, year built,
building description, two class fields. Colorado's real Douglas layer has none
of the sqft or year-built fields.

It was caught by reading sample records, not the schema: situs addresses on
`RALSTON`, `MILITARY AVE`, `Q ST`, `DODGE ST`. Confirmed by aggregation —
`PROP_CITY: OMAHA = 159,046`, `OWNER_STAT: NE = 207,174`.

**Rule: before mapping any parcel source, group by its owner-state or
situs-city field and confirm the answer is Colorado.** A schema that looks
unusually good is a reason for more suspicion, not less.

The county-assessor adapter enforces this as a **locality assertion**: after
the first page of every county run, it checks that the dominant owner state or
situs city matches the county config and aborts the run loudly if it does not.
This runs every county, every time — not once at setup.

---

## Adopted sources

| County | Endpoint | Records | Class field | Owner | Mailing | Situs | Bldg sqft | Yr built |
|---|---|---:|---|:-:|:-:|:-:|:-:|:-:|
| Denver | `services1.arcgis.com/zdB7qR0BtYrg0Xpl/.../ODC_PROP_PARCELS_A/FeatureServer/245` | 240,370 | `D_CLASS_CN` (104 vals) | ✅ | ✅ | ✅ | ✅ `COM_GROSS_AREA` | ✅ |
| Jefferson | `services.arcgis.com/PFikmPaTMlt2KX1O/.../Jeffco_Parcels/FeatureServer/0` | 248,974 | `TAXCLS` (state ARL codes) | ✅ `OWNNAM` | ✅ | ✅ `PRPADDRESS` | ✅ `LGLSQFT` | ✅ `STTYRBLT` |
| Arapahoe | `gis.arapahoegov.com/arcgis/rest/services/OpenDataService/FeatureServer/0` | 232,948 | **`PUC`** (53 vals) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Douglas **(CO)** | `services.arcgis.com/seTexOicoRXDvRsJ/.../Parcels_A_view/FeatureServer/0` | 165,388 | `ACCOUNT_TYPE_CODE` (12 vals) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Boulder | `maps.bouldercounty.org/arcgis/rest/services/PARCELS/PARCELS_OWNER/FeatureServer/0` | 140,990 | `AcctType` (23 vals) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Broomfield | `services1.arcgis.com/vXSRPZbyyOmH9pek/.../Parcels/FeatureServer/0` | 27,531 | `ACCOUNTTYPE` (18 vals) | ✅ | ✅ | ✅ | ❌ | ✅ `ACTUALYEARBUILT` |
| Adams | statewide layer, `countyName='Adams'` | 188,475 | `landUseDsc` (8 vals) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Larimer | statewide layer, `countyName='Larimer'` | 180,961 | `landUseDsc` (12 vals) | ✅ | ✅ | ✅ | ❌ | ❌ |

**Corrections to the earlier discovery report:**
- Arapahoe's class field is `PUC`, **not** `Classification`. `Classification`
  is a cartographic record type (`Parcel`, `CartoCondo`, `MultiParcel`,
  `Common Area`, `Right of Way`) with no land-use meaning.
- Douglas has **no** building sqft and **no** year built. The fields that
  suggested otherwise belonged to the Nebraska layer.
- Only **Denver, Jefferson, and Broomfield** carry building sqft or year built.

## Colorado ARL classification codes — the only standardized vocabulary

Jefferson County publishes the **state Assessor's Reference Library code** in
`TAXCLS`, and it is the only consistent property-class scheme found anywhere in
the Front Range. Every other county uses its own free text.

| Prefix | Meaning | Jefferson examples |
|---|---|---|
| `0xxx` | Vacant land | 0100, 0200, 0300, 0510-0550 |
| `1xxx` | Residential | 1112 (SFR, 177,749), 1115, 1120, 1125, 1230 (condo) |
| **`2xxx`** | **Commercial** | 2112, 2120, 2130, 2135, 2245 |
| **`3xxx`** | **Industrial** | 3230 |
| `4xxx` | Agricultural | 4137, 4147, 4177 |
| `9xxx` | Exempt / government | 9129, 9139, 9149, 9159, 9169, 9170, 9179 |

Commercial filtering for Jefferson is therefore `TAXCLS LIKE '2%' OR TAXCLS
LIKE '3%'` — unambiguous, and stable across reassessment years in a way that
free-text descriptions are not.

**Worth pursuing:** if other counties expose the ARL code anywhere (a secondary
field, a bulk export, the assessor's own portal), migrating to it would give a
single vocabulary across all counties and remove the per-county mapping tables
entirely. Arapahoe's Assessor Data Mart is the first place to look. Denver's
`PROP_CLASS` and `D_CLASS` fields are numeric and may already be ARL — they
were not checked during this pass.

## Statewide layer

`gis.colorado.gov/public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/FeatureServer/0`
— 2,599,761 statewide, 1,908,785 across our eleven counties.

Good: `owner`, `owner2`, `ownerAdd`/`ownAddCty`/`ownAddStt`/`ownAddZip`,
`situsAdd`/`sitAddCty`/`sitAddZip`, `apprValTot`, `asedValTot`, `landSqft`.

Cannot replace per-county sources:
- No building sqft, no year built, no unit count.
- `landUseCde` is **100% blank** across all eleven counties (1,908,785 rows —
  exactly our footprint total).
- `landUseDsc` is blank for entire counties: El Paso 277,007 (100%),
  Boulder 144,551 (100%), Teller 60%, Jefferson 19%.
- Where present it is county-specific free text, so a per-county mapping is
  needed regardless.

Used as the owner+class source for **Adams** and **Larimer**, whose own
ArcGIS layers lack a usable class field.

---

## Deferred counties

### El Paso — BLOCKS THE ENTIRE colorado_springs MARKET

Public ArcGIS layer `gisservices.elpasoco.com/arcgis2/rest/services/HubPublic/Parcels/MapServer/0`
holds 276,880 parcels but is **geometry-only**. Complete field list:

```
OBJECTID, PARCEL, HYPERLINK, InPoly_FID, MaxSimpTol, MinSimpTol,
Shape, Shape.STArea(), Shape.STLength()
```

No owner, no class, no address. The statewide layer's `landUseDsc` is 100%
blank for El Paso's 277,007 records, so it is no help either.

**Not yet attempted:** `assessor.elpasoco.com` bulk download; an El Paso open
data portal outside the ArcGIS Hub catalog; a direct records request to the
Assessor's office; the `PPACG_Parcels` regional layer
(`services1.arcgis.com/0plDVQODvYjBRQXP/.../PPACG_Parcels`), which covers the
Pikes Peak region and may carry attributes the county layer omits.

### Weld — PARTIALLY BLOCKS fort_collins

`gis.weldgov.com` does not resolve (DNS failure). No parcel layer found on the
ArcGIS Online catalog.

**Not yet attempted:** `weldgov.com` for current GIS links; the statewide layer
as an owner-only fallback (163,491 Weld parcels are present in it — land-use
coverage there is unverified).

### Teller — LOW PRIORITY

Nothing on the ArcGIS Online catalog. 31,494 parcels in the statewide layer,
~60% with blank `landUseDsc`. Small population; least valuable of the gaps.

---

## Government owner blocklist — measured, not assumed

Exempt-class parcels are mostly government, and a short blocklist does not
catch them. Measured against Douglas's 11,657 `Exempt` parcels:

| blocklist | survivors | government caught |
|---|---:|---:|
| 6 patterns (`CITY AND COUNTY OF`, `STATE OF`, `SCHOOL DISTRICT NO`, `COUNTY OF`, `UNITED STATES`, `DEPARTMENT OF`) | **11,502** | 1.3% |
| 20 patterns (adds `TOWN OF`, `CITY OF`, `%DISTRICT%`, `%METRO%`, `%AUTHORITY%`, `%WATER%`, …) | 1,024 | 91% |
| 24 patterns (adds `%DEPT %`, `%DEPT OF%`, `%REGENTS%`, `%NATURAL RESOURCES%`) | **361** | **97%** |

The jump from 20 to 24 is `COLORADO DEPT OF TRANSPORTATION` (621 parcels) —
the data abbreviates "DEPT", so a `%DEPARTMENT%` pattern misses it entirely.

Boulder's 6,853 `EXEMPT` parcels behave differently: 1,316 survive the
24-pattern list, and they are largely affordable-housing LLCs (`SPARK WEST
LLLP` 92, `JOSEPHINE COMMONS LLC` 81) plus universities and hospitals — real
prospects, not noise.

Special districts are the trap worth remembering: metro districts, water &
sanitation districts, parks & recreation districts, and community authority
boards are government, own many parcels, and share no naming convention with
"city" or "county".

## Worth evaluating

**Arapahoe Assessor Data Mart** — `gis.arapahoegov.com/AssessorDataExport/`,
a weekly bulk export. Arapahoe is our second-largest county (232,948 parcels)
and its ArcGIS layer has no building sqft. If the Data Mart carries improvement
area, it closes the largest single sqft gap in the adopted set.
