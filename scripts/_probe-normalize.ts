import { normalizeName, normalizeToCore, tokenSimilarity, sharedDistinctiveTokens, coreIsDistinctive } from "./lib/normalize"

const specCases: Array<[string, string]> = [
  ["HENSEL PHELPS CONSTRUCTION CO", "HENSEL PHELPS"],
  ["PCL CONSTRUCTION SERVICES INC", "PCL"],
  ["TURNER CONSTRUCTION CO ATTN: TAX DEPT.", "TURNER"],
  ["MILENDER WHITE CONSTRUCTION CO", "MILENDER WHITE"],
]

console.log("=== spec examples ===")
let fail = 0
for (const [input, want] of specCases) {
  const got = normalizeToCore(input)
  const ok = got === want
  if (!ok) fail++
  console.log(`${ok ? "PASS" : "FAIL"}  "${input}"\n        -> "${got}"${ok ? "" : `   (want "${want}")`}`)
}

console.log("\n=== real Phase 2 duplicate pairs ===")
const pairs: Array<[string, string]> = [
  ["Hensel Phelps", "HENSEL PHELPS CONSTRUCTION CO"],
  ["PCL Construction", "PCL CONSTRUCTION SERVICES INC"],
  ["Milender White", "MILENDER WHITE CONSTRUCTION CO"],
  ["Swinerton", "SWINERTON BUILDERS"],
  ["Turner Construction", "TURNER CONSTRUCTION CO ATTN: TAX DEPT."],
  ["GH Phipps Construction", "GERALD H PHIPPS INC DBA GH PHIPPS CONSTRUCTION"],
  ["Mortenson", "M A MORTENSON COMPANY"],
  ["Saunders Construction", "SAUNDERS CONSTRUCTION INC"],
]
for (const [a, b] of pairs) {
  const ca = normalizeToCore(a)
  const cb = normalizeToCore(b)
  const sim = tokenSimilarity(a, b)
  const shared = sharedDistinctiveTokens(a, b)
  const l3 = ca === cb
  const l4 = sim >= 0.7 && shared.length > 0
  console.log(
    `${l3 ? "L3" : l4 ? "L4" : "--"}  "${a}" / "${b}"\n` +
      `      core: "${ca}" vs "${cb}"  sim=${sim.toFixed(2)}  distinctive=[${shared.join(",")}]`,
  )
}

console.log("\n=== false-positive guards (must NOT match) ===")
const negatives: Array<[string, string]> = [
  ["Summit Properties LLC", "Summit Capital Holdings"],
  ["Colorado Construction Group", "Colorado Building Services"],
  ["Rocky Mountain Development", "Rocky Mountain Ventures"],
  ["PCL Construction", "PCL Capital Holdings"],
]
for (const [a, b] of negatives) {
  const ca = normalizeToCore(a)
  const cb = normalizeToCore(b)
  const sim = tokenSimilarity(a, b)
  const shared = sharedDistinctiveTokens(a, b)
  // Same rule the cascade uses: an equal core only counts when it is
  // distinctive; otherwise it needs a city match, which these pairs lack.
  const l3 = ca === cb && coreIsDistinctive(ca)
  const l4 = sim >= 0.7 && shared.length > 0
  const wouldMatch = l3 || l4
  console.log(
    `${wouldMatch ? "!! MATCHES" : "ok  blocked"}  "${a}" / "${b}"  ` +
      `core "${ca}" vs "${cb}" sim=${sim.toFixed(2)} distinctive=[${shared.join(",")}] ` +
      `coreDistinctive=${coreIsDistinctive(ca)}`,
  )
}

console.log("\n=== tier 1 unchanged ===")
console.log(`normalizeName("Acme Roofing, LLC") = "${normalizeName("Acme Roofing, LLC")}"`)
console.log(`normalizeName("Acme Roofing Inc.") = "${normalizeName("Acme Roofing Inc.")}"`)
process.exit(fail > 0 ? 1 : 0)
