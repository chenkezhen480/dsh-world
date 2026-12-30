// One fixed computer desk, one replaceable table. Shared by World, the observer and the offline demo.
// Only these short keys cross the save/snapshot boundary. Nothing here accepts positions or external assets.
const tables = Object.freeze({ round: '圆餐桌', linen: '方餐桌', studio: '画桌' });
const pictures = Object.freeze({ whale: '鲸海', blossom: '春樱', moon: '月夜' });
const has = (items, value) => typeof value === 'string' && Object.hasOwn(items, value);
export const tablePreset = value => has(tables, value) ? value : 'round';
export const artPreset = value => has(pictures, value) ? value : 'whale';

export function furnishing(life) {
  const key = tablePreset(life?.tablePreset), title = tables[key], picture = pictures[artPreset(life?.artPreset)];
  const studio = key === 'studio';
  const near = studio ? '画架上摆着《' + picture + '》，桌上放着调色盘和笔筒，吃饭可以去厨房'
    : key === 'linen' ? '方餐桌铺着蓝格桌旗，摆着两只深蓝描边的瓷盘，两边各一把椅子'
    : '圆餐桌铺着蕾丝桌布，上面有鲸鱼茶壶、两个杯子和一小盆绣球，两边各一把椅子';
  return { title, name: studio ? title : '餐桌', near, label: studio ? title + ' · ' + picture : title,
    center: '餐厅里是蓝色地毯和' + title + '，左边通厨房，后面上一级台阶是卧室，右边穿过木隔断是客厅' };
}

function choose(items, value) {
  const name = typeof value === 'string' ? value.trim() : '';
  const key = Object.keys(items).find(id => items[id] === name || id === name);
  if (!key) throw new Error('what 只能选' + Object.values(items).join('、'));
  return key;
}

// Return a validated key only. World owns all access checks, timing and persistence.
export const FURNITURE = Object.freeze({
  tables, pictures, describe: furnishing,
  table: value => choose(tables, value),
  picture: value => choose(pictures, value),
});
