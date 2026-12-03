'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const BP = require('../src/core/blueprints');
const SC = require('../src/main/smartcitizen');

const INI = [
  'item_NamePOWR_AMRS_S01_JS300_SCItem=JS-300',
  'item_DescPOWR_AMRS_S01_JS300_SCItem=Item Type: Power Plant\\nManufacturer: Amon & Reese Co.\\nSize: 1\\nGrade: A \\nClass: Military\\n\\nThis high-end, military-grade component. Grade: Z',
  'item_Name_RADR_CHCO_S02_BroadSpec=BroadSpec',
  'item_Desc_RADR_CHCO_S02_BroadSpec=Item Type: Radar\\nManufacturer: Chimera Communications\\nSize: 2\\nGrade: B\\nClass: Industrial\\n\\nText',
  'item_NameKLWE_Pistol=Arclight Pistol',
  'item_DescKLWE_Pistol=Manufacturer: Klaus & Werner\\nItem Type: Pistol\\nClass: Energy (Laser)\\n\\nText',
].join('\r\n');
const INDEX = [
  { k: 'bp_craft_powr_amrs_s01_js300_scitem', n: 'JS-300', c: 'Power Plants' },
  { k: 'bp_craft_radr_chco_s03_broudspec', n: 'BroadSpec', c: 'Radars' }, // typo'd key: falls back to the name
  { k: 'bp_craft_klwe_pistol_energy_01', n: 'Arclight Pistol', c: 'Pistol' },
];

test('parseFacts reads the description header only', () => {
  const f = BP.parseFacts('Item Type: Cooler\\nManufacturer: Lightning Power Ltd. \\nSize: S1\\nGrade: c\\nClass: Civilian\\n\\nBody. Grade: A');
  assert.deepEqual(f, { type: 'Cooler', manufacturer: 'Lightning Power Ltd.', size: '1', grade: 'C', cls: 'Civilian' });
  assert.equal(BP.parseFacts('Size: S3\\nGrade: 1').grade, undefined, 'bomb racks use numeric grades, not A-D');
});

test('rows: grade from the blueprint key, else from the item name; dedupes and sorts', () => {
  const rows = BP.rows(['JS-300', 'BroadSpec', 'Arclight Pistol', 'js-300', 'Unknown Thing'], INDEX, BP.descIndex([INI]));
  assert.deepEqual(rows.map((r) => r.name), ['Arclight Pistol', 'BroadSpec', 'JS-300', 'Unknown Thing']);
  const js = rows.find((r) => r.name === 'JS-300');
  assert.equal(js.grade, 'A'); assert.equal(js.type, 'Power plant'); assert.equal(js.cls, 'Military'); assert.equal(js.component, true);
  const bs = rows.find((r) => r.name === 'BroadSpec');
  assert.equal(bs.grade, 'B'); assert.equal(bs.size, '2'); assert.equal(bs.type, 'Radar');
  const p = rows.find((r) => r.name === 'Arclight Pistol');
  assert.equal(p.grade, ''); assert.equal(p.component, false);
  assert.equal(rows.find((r) => r.name === 'Unknown Thing').blueprint, '');
});

test('match: catalog item by name, listing by item id or title (whole name only)', () => {
  const catalog = { items: [{ id: 1774, name: 'JS-300', id_category: 20 }, { id: 9, name: 'Broadspec', id_category: 21 }] };
  const rows = BP.rows(['JS-300', 'BroadSpec', 'JS-3', 'Arclight Pistol'], INDEX, BP.descIndex([INI]));
  const listings = [
    { id: 'a', id_item: 1774, title: 'Something else', label: '' },
    { id: 'b', id_item: 0, title: 'Arclight Pistol - Q500-599 price - multipliers in description', label: '' },
  ];
  const m = BP.match(rows, listings, catalog);
  const by = (n) => m.find((r) => r.name === n);
  assert.equal(by('JS-300').item.id, 1774); assert.equal(by('JS-300').listing.id, 'a');
  assert.equal(by('BroadSpec').item.id, 9, 'case-insensitive catalog match'); assert.equal(by('BroadSpec').listing, null);
  assert.equal(by('Arclight Pistol').listing.id, 'b');
  assert.equal(by('JS-3').listing, null, '"JS-300" is not a listing for "JS-3"');
});

test('listingFor: set and "All Variants" listings cover their pieces, not the plain model', () => {
  const sets = [{ id: 's', title: 'Testudo Purgatory Camo Set' }, { id: 'v', title: 'Novian Crossbows - All Variants - Made to Order' },
    { id: 'm', title: 'Morozov-SH-I Life Force Complete Set' }];
  const f = (n) => (BP.listingFor(n, sets, null) || {}).id || null;
  assert.equal(f('Testudo Arms Purgatory Camo'), 's');
  assert.equal(f('Testudo Backpack Purgatory Camo'), 's');
  assert.equal(f('Testudo Core'), null);
  assert.equal(f('Testudo Core Clanguard'), null);
  assert.equal(f('Novian "Ghostmaker" Crossbow'), 'v');
  assert.equal(f('Novian Crossbow'), 'v');
  assert.equal(f('Morozov-SH Core'), null);
});

test('smartcitizen.scan reads the LIVE cache named by the registry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
  const cache = path.join(dir, 'LIVE', 'cache'); fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'crafting_index.json'), JSON.stringify({ blueprints: INDEX }));
  fs.writeFileSync(path.join(cache, 'base.ini'), '\uFEFF' + INI);
  const r = await SC.scan({ registry: { owned_items: JSON.stringify(['JS-300', 'Nope']), user_data_dir: dir, active_channel: 'PTU' } });
  assert.equal(r.channel, 'LIVE'); assert.equal(r.owned, 2); assert.equal(r.notIndexed, 1);
  assert.equal(r.rows.find((x) => x.name === 'JS-300').grade, 'A');
  await assert.rejects(SC.scan({ registry: { owned_items: '[]', user_data_dir: dir } }), /no owned blueprints/);
  await assert.rejects(SC.scan({ registry: { owned_items: '["x"]', user_data_dir: path.join(dir, 'missing') } }), /crafting data was not found/);
});

test('parseReg reads reg query output', () => {
  const v = SC.parseReg('\r\nHKEY_CURRENT_USER\\Software\\Osiris DevWorks\\Smart Citizen\r\n    user_data_dir    REG_SZ    C:\\Users\\x\\Documents\\Smart Citizen\r\n    owned_items    REG_SZ    ["A B", "C"]\r\n');
  assert.equal(v.user_data_dir, 'C:\\Users\\x\\Documents\\Smart Citizen');
  assert.deepEqual(JSON.parse(v.owned_items), ['A B', 'C']);
});
