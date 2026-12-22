import assert from "node:assert/strict";
import {captureSize,buildSizeCatalog,evaluate,extractSpec} from "./storage-size-core.mjs";
const p={itemCode:"1106010029150",verifiedCode:true,itemCodeSource:"visible_label",title:"バッグ",url:"https://francfranc.com/products/1106010029150",checkedAt:"2026-12-15T00:00:00Z"};
const html='<table><tr><th>サイズ</th><td>W535×D195×H350mm</td></tr><tr><th>素材</th><td>ポリエステル</td></tr><tr><th>品番</th><td>1106010029150</td></tr></table>';
const rows=new Map(),catalog={products:[p,{...p,itemCode:"1106010029174",url:"https://francfranc.com/products/1106010029174"},{...p,verifiedCode:false,itemCode:"1106080061715"}]};
captureSize(rows,p,html);assert.equal(rows.size,1);
assert.equal(rows.get(p.itemCode).storageVolumeLiters,5.6175);
assert.equal(rows.get(p.itemCode).confidence,"estimated");
const result=buildSizeCatalog(catalog,rows);assert.equal(result.targetCount,2);assert.equal(result.calculated,1);assert.equal(result.unknown,1);
assert.equal(buildSizeCatalog(catalog,new Map(),result).rows[0].freshness,"previous");
assert.equal(buildSizeCatalog(catalog,new Map([[p.itemCode,null]]),result).rows[0].freshness,"unknown");
assert.equal(buildSizeCatalog({products:[{...p,url:p.url+"?variant=123"}]},new Map(),result).rows[0].freshness,"unknown");
captureSize(rows,p,html.replace("535","536"));assert.equal(rows.get(p.itemCode),null);
assert.equal(extractSpec(html,"1106010029174"),null);
const r={pos:p.itemCode,title:p.title,material:"ポリエステル",sourceUrl:p.url};
assert.equal(evaluate({...r,sizeText:"バッグ:約W350×H340mm ポーチ:約W138×D100×H35mm"}).storageVolumeLiters,null);
assert.equal(evaluate({...r,sizeText:"チャーム:W80×D40×H65mm、エコバッグ:W260×D110×H450mm"}).storageVolumeLiters,null);
assert.equal(evaluate({...r,sizeText:"パッケージ:W99×D59×H270mm ボトル:W90×D35×H90mm"}).method,"official_package_dimensions");
assert.equal(evaluate({...r,title:"フェイスタオル",sizeText:"W340×D800mm"}).storageVolumeLiters,1.088);
assert.equal(evaluate({...r,title:"クッションカバー",sizeText:"W450×D450mm"}).confidence,"estimated");
assert.equal(evaluate({...r,title:"掛け布団",sizeText:"W2100×D1500mm"}).storageVolumeLiters,null);
console.log("Size catalog integration fixtures passed; no network requests.");

// Store-facing recovery: explicit outer packaging, folded state and nonstandard size notation.
function rescue(title,sizeText,packageText=null){
 return evaluate({...r,title,sizeText,packageText});
}
const kitchen=rescue("GO TABLE 鍋・フライパン6点セット","外箱:W310×D310×H130mm\n16cm鍋:W175×D175×H85mm 容量1.7L");
assert.equal(kitchen.method,"official_package_dimensions");
assert.equal(kitchen.storageVolumeLiters,12.493);
const plate=rescue("美濃焼 彩り プレート M","約φ200mm×H20mm");
assert.equal(plate.storageVolumeLiters,0.8);
assert.equal(plate.method,"official_round_bounding_box");
assert.equal(plate.confidence,"approximate");
const umbrella=rescue("折りたたみ傘","親骨の長さ:470mm たたんだサイズ:約L270×W50×D60mm");
assert.equal(umbrella.storageVolumeLiters,0.81);
assert.equal(umbrella.method,"official_folded_dimensions");
assert.equal(rescue("アート テーブル","W600×D480×H310mm(天板厚み15mm)収納時:W600×D480×H40mm").storageVolumeLiters,11.52);
assert.equal(rescue("ベル チェア","W500×D560×H810(SH430)mm").storageVolumeLiters,226.8);
assert.equal(rescue("容器","高さ4cm×幅50mm×奥行き3cm").storageVolumeLiters,0.06);
assert.equal(rescue("まくらカバー","W700×D500mm").storageVolumeLiters,null);
assert.equal(rescue("長傘","直径(使用時):970mm 長さ:880mm").storageVolumeLiters,null);
assert.equal(rescue("長傘","φ970×H880mm").storageVolumeLiters,null);
assert.equal(rescue("折りたたみ傘","ケース収納時:W60×D80×H240mm(外袋・持ち手含む:H340mm)").storageVolumeLiters,null);
assert.equal(rescue("ディッシュバスケット","W360~490×D200×H68mm").storageVolumeLiters,null);
assert.equal(rescue("コップ","内径:φ50×H60mm").storageVolumeLiters,null);
assert.equal(rescue("コップ","φ50×H60mm(使用時)").storageVolumeLiters,null);
assert.equal(rescue("セット","外箱:W310×D310×H130mm\n箱:W400×D400×H100mm").storageVolumeLiters,null);
assert.equal(rescue("セット","小:W50×D100×H20mm\n大:W75×D125×H30mm").storageVolumeLiters,null);
assert.equal(rescue("収納ケース","W20cm×D30×H40(SH30)mm").storageVolumeLiters,null);
console.log("Size recovery fixtures passed: package/folded priorities, geometry, units, main item and ambiguous sizes remaining unknown.");

// Previously unresolved official wording; only exact complete external or packed
// dimensions may be recovered. No guessed thickness or component-based totals.
const phrasing=(title,sizeText)=>evaluate({pos:"1101020052228",title,sourceUrl:"https://francfranc.com/products/1101020052228",sizeText,packageText:null,material:"鉄",checkedAt:"2026-12-22T00:00:00Z",sourceType:"live_page_verified_pos"});
const grill=phrasing("レンジ グリルパン","外形:W260×D220×H90mm(ふた含む)、内形:W208×D208×深さ30mm");
assert.equal(grill.method,"official_product_bounding_box");assert.equal(grill.storageVolumeLiters,5.148);
const folded=phrasing("フォールディングテーブル","W800×D450×H350mm(折り畳んだ際:約W800×D450×H100mm)");
assert.equal(folded.method,"official_folded_dimensions");assert.equal(folded.storageVolumeLiters,36);
const frame=phrasing("パールビーズミラー","W430×D25×H590(掛けた時)mm");
assert.equal(frame.method,"official_product_bounding_box");assert.equal(frame.storageVolumeLiters,6.3425);
assert.equal(phrasing("ディッシュバスケット","W360~490×D200×H68mm").storageVolumeLiters,null);
assert.equal(phrasing("ブックエンド 2個セット","ブルー:W100×D100×H115mm、ホワイト:W85×D105×H115mm").storageVolumeLiters,null);
console.log("Exact external and folded wording recovery passed; ranges/component-only dimensions still unknown.");
