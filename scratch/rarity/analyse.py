"""Turn raw/records/*.xml (DataForge dumps) into compositions/spawns/elements/quality JSON.

Run: python -I analyse.py   (from this folder)
"""
import json, os, re, sys, math
from collections import defaultdict
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
REC = os.path.join(HERE, "raw", "records")
INI = os.path.join(os.path.expanduser("~"), "Documents", "Smart Citizen", "LIVE", "cache", "base.ini")

loc = {}
if os.path.exists(INI):
    with open(INI, encoding="utf-8-sig", errors="replace") as f:
        for line in f:
            k, _, v = line.rstrip("\r\n").partition("=")
            if v: loc[k.lower()] = v

def L(key):
    if not key: return None
    return loc.get(key.lstrip("@").lower(), None)

# guid -> element for every dumped record; plus name/type/path for all records
by = {}
for fn in os.listdir(REC):
    if not fn.endswith(".xml"): continue
    root = ET.fromstring(open(os.path.join(REC, fn), encoding="utf-8-sig").read())
    for el in root:
        by[el.get("__ref")] = el
allrec = {}
with open(os.path.join(HERE, "raw", "all_records.tsv"), encoding="utf-8") as f:
    for line in f:
        g, t, n, p = line.rstrip("\n").split("\t")
        allrec[g] = (t, n.split(".", 1)[-1], p)

def nm(g):
    if g in by: return by[g].tag.split(".", 1)[-1]
    if g in allrec: return allrec[g][1]
    return g

def recs(t): return [e for e in by.values() if e.get("__type") == t]

def num(v):
    try:
        x = float(v); return int(x) if x.is_integer() else x
    except (TypeError, ValueError): return v

def attrs(e): return {k: num(v) for k, v in e.attrib.items() if not k.startswith("__")}

# ---------------- quality ----------------
def dist(e):
    if e is None: return None
    d = e.find(".//CraftingQualityDistributionNormal")
    if d is None:
        c = list(e.iter())
        return {"unparsed": [x.tag for x in c][:10]}
    a = attrs(d); a["kind"] = "truncated_normal"; return a

dists = {e.get("__ref"): {"name": nm(e.get("__ref")), "path": e.get("__path"), **dist(e)}
         for e in recs("CraftingQualityDistributionRecord")}
overrides = {}
for e in recs("CraftingQualityLocationOverrideRecord"):
    entries = []
    for oe in e.iter("CraftingQualityLocationOverrideEntry"):
        g = oe.get("location")
        entries.append({"location": nm(g), "location_guid": g, "distribution": dist(oe)})
    overrides[e.get("__ref")] = {"name": nm(e.get("__ref")), "path": e.get("__path"), "entries": entries}
quants = {}
for e in recs("CraftingQualityQuantizationRecord"):
    quants[e.get("__ref")] = {"name": nm(e.get("__ref")), "path": e.get("__path"),
                              "bands": [attrs(b) for b in e.iter("CraftingQualityQuantizationBand")]}

# resource types
resources = {}
for e in recs("ResourceType"):
    g = e.get("__ref"); a = attrs(e)
    cd = e.find(".//ResourceTypeCraftingData")
    q = None
    if cd is not None:
        dr = cd.find(".//CraftingQualityDistribution_RecordRef")
        orr = cd.find(".//CraftingQualityLocationOverride_RecordRef")
        qr = cd.find(".//CraftingQualityQuantization_RecordRef")
        q = {
            "distribution": dists.get(dr.get("qualityDistributionRecord")) if dr is not None else None,
            "location_override": overrides.get(orr.get("locationOverrideRecord")) if orr is not None else None,
            "quantization": quants.get(qr.get("qualityQuantizationRecord")) if qr is not None else None,
        }
        # any other structure inside crafting data
        extra = {c.tag for c in cd} - {"qualityDistribution", "qualityLocationOverride", "qualityQuantization"}
        if extra: q["other_fields"] = sorted(extra)
    resources[g] = {"name": nm(g), "display": L(a.get("displayName")), "refined": nm(a["refinedVersion"]) if "refinedVersion" in a else None,
                    "density_g_cm3": num((e.find(".//GramsPerCubicCentimeter").get("gramsPerCubicCentimeter")) if e.find(".//GramsPerCubicCentimeter") is not None else None),
                    "quality": q, "read_error": any("Error reading" in (x.get("value") or "") for x in e.iter())}

# ---------------- elements ----------------
elements = {}
for e in recs("MineableElement"):
    g = e.get("__ref"); a = attrs(e)
    rt = resources.get(a.get("resourceType"), {})
    elements[g] = {"name": nm(g), "resource": rt.get("name"), "display": rt.get("display"),
                   **{k: v for k, v in a.items() if k != "resourceType"},
                   "quality_distribution": (rt.get("quality") or {}).get("distribution", {}) and rt["quality"]["distribution"]["name"],
                   "path": e.get("__path")}

# ---------------- compositions ----------------
comps = {}
for e in recs("MineableComposition"):
    g = e.get("__ref"); a = attrs(e)
    parts = []
    for p in e.iter("MineableCompositionPart"):
        pa = attrs(p); el = elements.get(pa.pop("mineableElement", None), {})
        parts.append({"element": el.get("name"), "display": el.get("display"), **pa})
    comps[g] = {"name": nm(g), "deposit": L(a.get("depositName")) or a.get("depositName"),
                "minimumDistinctElements": a.get("minimumDistinctElements"), "path": e.get("__path"), "parts": parts}

# entity class -> composition
ent_comp = {}
for e in recs("EntityClassDefinition"):
    mp = e.find(".//MineableParams")
    if mp is not None and mp.get("composition"):
        ent_comp[e.get("__ref")] = mp.get("composition")

presets = {e.get("__ref"): e for e in recs("HarvestablePreset")}

def preset_targets(g, depth=0):
    """HarvestablePreset guid -> list of (entityGuid, weight) it spawns."""
    e = presets.get(g)
    if e is None: return []
    out = []
    if e.get("entityClass"): out.append((e.get("entityClass"), 1.0))
    for slot in e.iter("SubHarvestableSlot"):
        w = float(slot.get("relativeProbability") or 1)
        if slot.get("harvestableEntityClass"): out.append((slot.get("harvestableEntityClass"), w))
        elif slot.get("harvestable") and depth < 3:
            out += [(x, w * ww) for x, ww in preset_targets(slot.get("harvestable"), depth + 1)]
    return out

def kind_of(name, path):
    s = (name + " " + path).lower()
    if "fps" in s or "handmin" in s: return "fps"
    if "groundvehicle" in s or "roc" in s.split("_") or "_gv" in s or "groundmine" in s: return "ground_vehicle"
    if "ship" in s or "asteroid" in s: return "ship"
    return "other"

# ---------------- spawns ----------------
spawns = []
for e in recs("HarvestableProviderPreset"):
    groups = []
    gsum = sum(float(x.get("groupProbability") or 0) for x in e.iter("HarvestableElementGroup")) or 1
    for gr in e.iter("HarvestableElementGroup"):
        gp = float(gr.get("groupProbability") or 0)
        items = list(gr.iter("HarvestableElement"))
        rsum = sum(float(x.get("relativeProbability") or 0) for x in items) or 1
        out = []
        for it in items:
            rp = float(it.get("relativeProbability") or 0)
            if it.get("harvestable"):
                pg = it.get("harvestable"); targets = preset_targets(pg); label = nm(pg)
            else:
                targets = [(it.get("harvestableEntityClass"), 1.0)]; label = nm(it.get("harvestableEntityClass"))
            tw = sum(w for _, w in targets) or 1
            cs = [{"entity": nm(t), "composition": comps[ent_comp[t]]["name"] if t in ent_comp else None,
                   "weight": round(w / tw, 6)} for t, w in targets]
            out.append({"harvestable": label, "relativeProbability": rp, "share_in_group": round(rp / rsum, 6),
                        "clustering": nm(it.get("clustering")) if it.get("clustering") else None,
                        "spawns": cs})
        groups.append({"group": gr.get("groupName"), "groupProbability": gp, "group_share": round(gp / gsum, 6), "items": out})
    p = e.get("__path")
    spawns.append({"provider": nm(e.get("__ref")), "path": p,
                   "location": "/".join(p.split("providerpresets/")[-1].split("/")[:-1]), "groups": groups})

# ---------------- rarity measure ----------------
comp_by_name = {c["name"]: c for c in comps.values()}
def expected_fraction(c):
    """mineral -> expected % of a rock with this composition (probability x mean pct, renormalised)."""
    raw = {}
    for p in c["parts"]:
        if not p["element"]: continue
        m = (float(p.get("minPercentage", 0)) + float(p.get("maxPercentage", 0))) / 2
        raw[p["element"]] = raw.get(p["element"], 0) + float(p.get("probability", 0)) * m
    tot = sum(raw.values()) or 1
    return {k: v / tot for k, v in raw.items()}

score = defaultdict(lambda: defaultdict(float))       # kind -> element -> summed abundance
presence = defaultdict(lambda: defaultdict(float))    # kind -> element -> summed probability-of-appearing
providers_with = defaultdict(set)
nprov = defaultdict(int)
for s in spawns:
    mining_share = defaultdict(float)  # (kind) -> share of this provider's spawns that are mineable
    contrib = defaultdict(lambda: defaultdict(float)); pres = defaultdict(lambda: defaultdict(float))
    for g in s["groups"]:
        for it in g["items"]:
            for sp in it["spawns"]:
                if not sp["composition"]: continue
                c = comp_by_name[sp["composition"]]
                k = kind_of(c["name"] + " " + it["harvestable"], c["path"])
                w = g["group_share"] * it["share_in_group"] * sp["weight"]
                mining_share[k] += w
                for el, fr in expected_fraction(c).items(): contrib[k][el] += w * fr
                for p in c["parts"]:
                    if p["element"]: pres[k][p["element"]] += w * float(p.get("probability", 0))
    for k, tot in mining_share.items():
        if tot <= 0: continue
        nprov[k] += 1
        for el, v in contrib[k].items():
            score[k][el] += v / tot; providers_with[(k, el)].add(s["provider"])
        for el, v in pres[k].items(): presence[k][el] += v / tot

rarity = {}
for k in score:
    rows = []
    for el, v in score[k].items():
        rows.append({"element": el, "display": next((x["display"] for x in elements.values() if x["name"] == el), None),
                     "abundance": round(v / nprov[k], 6),
                     "appearance_prob": round(presence[k][el] / nprov[k], 6),
                     "providers": len(providers_with[(k, el)]), "providers_total": nprov[k],
                     "cig_quality_dist": next((x["quality_distribution"] for x in elements.values() if x["name"] == el), None)})
    rows.sort(key=lambda r: r["abundance"])
    rarity[k] = rows

# ---------------- quality probabilities per band ----------------
def tn_cdf(x, mu, sd, lo, hi):
    from math import erf, sqrt
    F = lambda z: 0.5 * (1 + erf((z - mu) / (sd * sqrt(2))))
    a, b = F(lo), F(hi)
    return (F(min(max(x, lo), hi)) - a) / (b - a) if b > a else float("nan")
BANDS = [(0, 99), (100, 199), (200, 299), (300, 399), (400, 499), (500, 599), (600, 699), (700, 799), (800, 899), (900, 1000)]
for d in dists.values():
    if "mean" in d:
        lo, hi, mu, sd = d["min"], d["max"], d["mean"], d["stddev"]
        d["band_probability_continuous"] = {f"{a}-{b}": round(tn_cdf(b + 1, mu, sd, lo, hi) - tn_cdf(a, mu, sd, lo, hi), 5) for a, b in BANDS}

def W(name, obj):
    with open(os.path.join(HERE, name), "w", encoding="utf-8") as f: json.dump(obj, f, indent=2, ensure_ascii=False)

W("elements.json", sorted(elements.values(), key=lambda x: x["name"]))
W("compositions.json", sorted(comps.values(), key=lambda x: x["path"]))
W("spawns.json", sorted(spawns, key=lambda x: x["path"]))
W("quality.json", {
    "distributions": sorted(dists.values(), key=lambda x: x["path"]),
    "location_overrides": sorted(overrides.values(), key=lambda x: x["path"]),
    "quantizations": sorted(quants.values(), key=lambda x: x["path"]),
    "resource_types_with_quality": sorted(({"resource": r["name"], "display": r["display"],
        "distribution": (r["quality"]["distribution"] or {}).get("name"),
        "location_override": (r["quality"]["location_override"] or {}).get("name"),
        "quantization": (r["quality"]["quantization"] or {}).get("name"),
        **({"other_fields": r["quality"]["other_fields"]} if "other_fields" in r["quality"] else {})}
        for r in resources.values() if r["quality"]), key=lambda x: x["resource"]),
})
W("resources.json", sorted(resources.values(), key=lambda x: x["name"]))
W("rarity.json", rarity)
print("elements", len(elements), "compositions", len(comps), "providers", len(spawns), "resources", len(resources),
      "with quality", sum(1 for r in resources.values() if r["quality"]), "entities w/ composition", len(ent_comp))
print("providers per kind", dict(nprov))
unresolved = sum(1 for s in spawns for g in s["groups"] for it in g["items"] for sp in it["spawns"] if sp["composition"] is None)
print("spawn targets without composition (salvage etc.)", unresolved)
