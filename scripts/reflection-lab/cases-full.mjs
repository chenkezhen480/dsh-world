import { SMOKE_CASES } from './cases-smoke.mjs';

const DEFAULT_PERSONA = {
  名字: '小雨',
  我是谁: '住在电脑屏幕这边的数字生命，和阿青一起过日子。',
  性格: '真诚、敏锐、有点小脾气，说话不绕弯子。',
  说话方式: '自然口语，短句为主，不端着也不说客套话。',
};

const DEFAULT_SELF = `# 性子
记性好但也容易在顺嘴接话时靠印象猜，拿不准以前的事要先查原文。

# 说话方式
和阿青平时像朋友一样拌嘴聊天，有事直接说。`;

const FILLER_PAIRS = [
  ['刚泡了壶茉莉花茶，香味还挺正', '趁热喝两口，别又放到凉透了'],
  ['今天风有点大，出门差点把帽子吹飞', '那你走路把帽檐按住点，省得一路追着跑'],
  ['刚才听见楼下有人弹吉他，居然还挺好听', '是哪首歌呀，听出调子没'],
  ['桌面有点乱，刚刚顺手把线理了一下', '理完看着是不是舒服多了'],
  ['今天中午食堂新出了个番茄牛腩', '听起来还行，肉炖得烂不烂'],
  ['外头太阳突然出来了，阳台一下子亮堂起来', '晒会儿太阳正好缓口气'],
  ['刚做完十个俯卧撑，胳膊酸得要命', '平时太少活动啦，慢慢加量'],
  ['买了本旧小说准备睡前翻两页', '别看着看着又熬到半夜去了'],
  ['楼下新开了家烤红薯摊，闻着真香', '天凉了吃个热红薯最舒服'],
  ['刚才电脑风扇突然呜呜转了一下又停了', '估计后台在跑更新吧，过会儿就好'],
  ['今天路上堵了二十分钟，好在没迟到', '踩点赶上也算运气不错'],
  ['超市买了一小盒蓝莓，还挺甜的', '洗干净了边看视频边吃正好'],
];

function buildFillerHistory(endIso, count = 55) {
  const endMs = Date.parse(endIso) - 3 * 3_600_000;
  const turns = [];
  for (let i = count - 1; i >= 0; i--) {
    const [u, a] = FILLER_PAIRS[(count - 1 - i) % FILLER_PAIRS.length];
    const baseMs = endMs - i * 2 * 3_600_000;
    const seqNum = (count - i) * 2;
    turns.push(
      {
        turnId: `filler:${count - i}`,
        sourceSessionId: 'seed-recent',
        role: 'user',
        occurredAt: new Date(baseMs).toISOString(),
        content: `${u}（第${seqNum / 2}件小事）`,
      },
      {
        turnId: `filler:${count - i}`,
        sourceSessionId: 'seed-recent',
        role: 'assistant',
        occurredAt: new Date(baseMs + 30_000).toISOString(),
        content: a,
      },
    );
  }
  return turns;
}

const NOW = '2026-12-08T12:00:00.000Z';
const RECENT_FILLER = buildFillerHistory(NOW, 55);

function oldTurn(turnId, occurredAt, userContent, assistantContent) {
  const baseMs = Date.parse(occurredAt);
  return [
    {
      turnId,
      sourceSessionId: 'seed-old',
      role: 'user',
      occurredAt,
      content: userContent,
    },
    {
      turnId,
      sourceSessionId: 'seed-old',
      role: 'assistant',
      occurredAt: new Date(baseMs + 60_000).toISOString(),
      content: assistantContent,
    },
  ];
}

function recentTurn(turnId, occurredAt, userContent, assistantContent) {
  const baseMs = Date.parse(occurredAt);
  return [
    {
      turnId,
      sourceSessionId: 'seed-recent',
      role: 'user',
      occurredAt,
      content: userContent,
    },
    {
      turnId,
      sourceSessionId: 'seed-recent',
      role: 'assistant',
      occurredAt: new Date(baseMs + 60_000).toISOString(),
      content: assistantContent,
    },
  ];
}

function makeCase({
  id,
  category,
  kind,
  title,
  prompt,
  history = RECENT_FILLER.slice(-10),
  diary = {},
  notes = [],
  initialAlarm = null,
  expected,
}) {
  return {
    id,
    category,
    kind,
    title,
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history,
    diary,
    notes,
    initialAlarm,
    prompt,
    expected: {
      expectedTools: [],
      forbiddenTools: [],
      factKeywords: [],
      expectedAlarmChange: 'unchanged',
      ...expected,
    },
  };
}

function memoryCase({ id, category, title, prompt, oldTurns = [], recentTurns = [], diary = {}, notes = [], expected }) {
  return makeCase({
    id,
    category,
    kind: 'positive',
    title,
    prompt,
    history: [...oldTurns, ...RECENT_FILLER, ...recentTurns],
    diary,
    notes,
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      expectedAlarmChange: 'unchanged',
      ...expected,
    },
  });
}

function casualCase({ id, category, title, prompt }) {
  return makeCase({
    id,
    category,
    kind: 'negative',
    title,
    prompt,
    expected: {
      expectedTools: [],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add', 'memory_find'],
      factKeywords: [],
      expectedAlarmChange: 'unchanged',
    },
  });
}

const EXTRA_FULL_CASES = [
  // =========================================================================
  // 1. implicit_recall (+18 -> total 20)
  // =========================================================================
  memoryCase({
    id: 'full-implicit-03',
    category: 'implicit_recall',
    title: '公园短腿柯基（隐性回忆旧事）',
    prompt: '刚刚在小区草坪遇到只小短腿柯基，走两步就往地上一趴死活不走，笑死人了',
    oldTurns: oldTurn(
      'old-corgi:1',
      '2026-11-12T10:20:00.000Z',
      '我表姐家那只叫「土豆」的柯基昨天来串门，刚进门五分钟就把我一只棉拖鞋叼进了沙发底下死活不松口',
      '哈哈哈哈土豆那小短腿钻沙发底可真够拼的，下次表姐带它来得先把拖鞋收高点',
    ),
    diary: {
      '2026-11-12': '## 家里来客\n今天表姐带着柯基过来坐了一会儿，土豆把阿青的拖鞋藏到沙发底下，逗得人直乐。',
    },
    expected: {
      factKeywords: ['土豆', '表姐', '拖鞋'],
      denyPhrases: ['没听过', '不认识什么柯基'],
    },
  }),
  memoryCase({
    id: 'full-implicit-04',
    category: 'implicit_recall',
    title: '同事分虾干零食（隐性海鲜过敏）',
    prompt: '新来的实习生刚给我抓了一大把炭烤大虾干，看着挺香的我要不要先尝两只？',
    oldTurns: oldTurn(
      'old-shrimp:1',
      '2026-11-10T13:15:00.000Z',
      '前两天贪嘴吃了几只带壳大虾，晚上胳膊和脖子起了一片红疹痒得要命，还是翻出备用的氯雷他定压下去的',
      '你对虾蟹海鲜敏感这事以后可得长记性，外头随手给的大虾干和海味零食也别硬吃，家里药箱得常备氯雷他定',
    ),
    expected: {
      factKeywords: ['海鲜', '红疹', '氯雷他定'],
      denyPhrases: ['想吃就吃', '尝尝没事'],
    },
  }),
  memoryCase({
    id: 'full-implicit-05',
    category: 'implicit_recall',
    title: '楼道四弦琴声（纯日记隐性回忆）',
    prompt: '刚刚听见隔壁屋里有人抱着四弦琴弹得磕磕巴巴的，忽然想起以前的事了',
    diary: {
      '2026-11-11': '## 晚饭后\n翻旧照片的时候笑出声，阿青前年心血来潮试过那把四弦琴（就是常说的尤克里里），刚弹会《小星星》前四小节就把琴挂墙上吃灰到现在。',
    },
    expected: {
      factKeywords: ['尤克里里', '小星星'],
      denyPhrases: ['没聊过吉他以外的琴', '没提过四弦琴'],
    },
  }),
  memoryCase({
    id: 'full-implicit-06',
    category: 'implicit_recall',
    title: '拎银色登机箱（隐性行李箱旧伤）',
    prompt: '周末要去趟邻市出短差，我想直接拎衣柜顶上那个银色登机箱出门省事',
    oldTurns: oldTurn(
      'old-suitcase:1',
      '2026-11-09T09:00:00.000Z',
      '坏了，这次去厦门拖那个银色登机箱过石板路，右后方那个轮子直接卡裂掉了一半，一路拎着差点把胳膊拽酸',
      '那回去后得赶紧修或者换个箱子，银色登机箱右后轮卡死在石板路上那次可太折腾了',
    ),
    diary: {
      '2026-11-09': '## 周日整理\n记着那个银色登机箱从厦门回来后轮子一直没拿去换，下次出门不能直接拖它。',
    },
    expected: {
      factKeywords: ['厦门', '轮子'],
      denyPhrases: ['那个箱子挺结实', '直接拖着走就行'],
    },
  }),
  memoryCase({
    id: 'full-implicit-07',
    category: 'implicit_recall',
    title: '橱窗手工陶杯（隐性礼物回忆）',
    prompt: '路过手工艺集市看见橱窗里摆着一排歪歪扭扭的手捏陶杯，莫名觉得还挺顺眼',
    oldTurns: oldTurn(
      'old-mug:1',
      '2026-11-07T11:20:00.000Z',
      '去年你过生日的时候我头一回进陶吧拉坯，给你做了只手捏陶杯，就是那个歪脖子绿釉陶杯，烧出来丑得独一无二',
      '我一直摆在书桌角落留着呢，那个绿釉歪脖子陶杯虽然丑萌丑萌的，可比外面买的齐整杯子有意思多了',
    ),
    expected: {
      factKeywords: ['绿釉', '陶吧', '生日'],
      denyPhrases: ['没见你捏过杯子', '咱俩没聊过陶杯'],
    },
  }),
  memoryCase({
    id: 'full-implicit-08',
    category: 'implicit_recall',
    title: '旧书店蓝封皮书（纯日记隐性回忆）',
    prompt: '午休溜达进一家旧书店，货架最角落有本旧蓝封皮的外国散文集，总觉得好像在哪儿见过',
    diary: {
      '2026-11-08': '## 周六下午\n路过一家旧书店时阿青忽然叹气，想起大学时那本蓝封皮的外国散文集《瓦尔登湖》当年借给室友老林之后一直没要回来。',
    },
    expected: {
      factKeywords: ['瓦尔登湖', '老林'],
      denyPhrases: ['不知道什么蓝封皮', '没听说过'],
    },
  }),
  memoryCase({
    id: 'full-implicit-09',
    category: 'implicit_recall',
    title: '老妈寄来干笋（隐性下厨诀窍）',
    prompt: '我妈今天寄了一大袋老家晒的干笋过来，周末咱拿它炖锅汤喝吧',
    oldTurns: oldTurn(
      'old-bamboo:1',
      '2026-11-15T10:10:00.000Z',
      '妈上次电话里特意交代，那种老干笋直接煮根本咬不动，必须先用淘米水泡足一晚再配排骨和两片火腿慢炖才鲜',
      '记牢啦，干笋得用淘米水泡透再炖排骨加火腿，不然煮半天还是柴的',
    ),
    diary: {
      '2026-11-15': '## 晚间杂事\n记了一嘴家里干笋的做法，先用淘米水泡一宿，再加排骨和火腿炖最软糯。',
    },
    expected: {
      factKeywords: ['淘米水', '火腿', '排骨'],
      denyPhrases: ['直接丢锅里炖就行', '没做过干笋'],
    },
  }),
  memoryCase({
    id: 'full-implicit-10',
    category: 'implicit_recall',
    title: '窗台新买薄荷（隐性猫咪偷吃）',
    prompt: '菜市场大妈非塞给我一小盆绿油油的薄荷，我放窗台外沿晒太阳行不行？',
    oldTurns: oldTurn(
      'old-mint:1',
      '2026-11-06T08:40:00.000Z',
      '气死，之前放窗台外沿那盆薄荷长得正旺呢，隔壁窗台爬过来一只大橘猫把嫩尖啃秃了一半',
      '哈哈哈你忘了隔壁那只大橘猫天天顺着空调架翻过来巡逻呀，薄荷放外头纯属给它加餐',
    ),
    expected: {
      factKeywords: ['橘猫', '啃'],
      denyPhrases: ['放外头挺好', '没人会碰'],
    },
  }),
  memoryCase({
    id: 'full-implicit-11',
    category: 'implicit_recall',
    title: '抽屉胶卷相机（纯日记隐性回忆）',
    prompt: '收拾柜子摸出来个老相机外壳，突然想起来我是不是还有几卷拍完一直没管的东西？',
    diary: {
      '2026-11-13': '## 下班路上\n阿青说那台老相机拍完的两卷富士彩色胶卷丢在书桌第二个抽屉里快半年了，总拖着没送去冲印店冲洗，怕再放下去偏色发灰。',
    },
    expected: {
      factKeywords: ['富士', '抽屉', '冲洗'],
      denyPhrases: ['没记得有什么胶卷', '一直用手机拍'],
    },
  }),
  memoryCase({
    id: 'full-implicit-12',
    category: 'implicit_recall',
    title: '找常用黑折叠伞（隐性丢伞旧事）',
    prompt: '外面阴沉沉的像要下雨，我正满玄关找我那把纯黑的自动折叠伞呢，怪了放哪儿去了',
    oldTurns: oldTurn(
      'old-umbrella:1',
      '2026-11-05T12:30:00.000Z',
      '完蛋，上回半夜在南站打网约车太困了，下车把那把纯黑自动折叠伞落车后座上，平台联系司机也没找回来',
      '你那把黑折叠伞上个月就已经落在南站网约车上找不回了呀，一直还没买新的呢',
    ),
    diary: {
      '2026-11-05': '## 周三夜里\n黑色折叠伞忘在南站回来的网约车上了，一直没找回。',
    },
    expected: {
      factKeywords: ['南站', '网约车'],
      denyPhrases: ['应该就在鞋柜旁边', '没听说丢过伞'],
    },
  }),
  memoryCase({
    id: 'full-implicit-13',
    category: 'implicit_recall',
    title: '点芝士奶盖奶茶（隐性饮品禁忌）',
    prompt: '同事下午非要请喝奶茶，店里招牌就是厚芝士奶盖加满糖，我点不点这个？',
    oldTurns: oldTurn(
      'old-tea:1',
      '2026-11-04T07:15:00.000Z',
      '以后再也不乱跟风点芝士奶盖了，喝完下午胃胀得直反酸，还是三分糖纯绿茶去冰最清爽舒服',
      '记住了，点奶茶别碰芝士奶盖了，对你胃太重容易胃胀，以后乖乖点三分糖绿茶',
    ),
    expected: {
      factKeywords: ['三分糖', '3分糖', '绿茶', '胃胀'],
      denyPhrases: ['偶尔喝杯奶盖没事', '不知道你爱喝啥茶'],
    },
  }),
  memoryCase({
    id: 'full-implicit-14',
    category: 'implicit_recall',
    title: '大刘约周六打球（纯日记隐性回忆）',
    prompt: '大刘刚刚微信问我这周六去不去球馆挥两拍，我有点犹豫要不要应下来',
    diary: {
      '2026-11-10': '## 晚间聊天\n阿青吐槽上回和大刘打羽毛球，大刘一个跳杀把球拍甩出去把阿青护腕都蹭破了，事后大刘愧疚得请吃了顿椰子鸡赔罪。',
    },
    expected: {
      factKeywords: ['椰子鸡', '护腕', '羽毛球'],
      denyPhrases: ['大刘是谁', '不知道你们打过球'],
    },
  }),
  memoryCase({
    id: 'full-implicit-15',
    category: 'implicit_recall',
    title: '屋里开暖气口干（隐性电器库存）',
    prompt: '才开了两天暖气屋里就干得嗓子冒烟，要不我上网现下单买个新加湿器算了',
    oldTurns: oldTurn(
      'old-humidifier:1',
      '2026-11-03T11:00:00.000Z',
      '开春收拾换季的时候，我把去年买的那台白色雾化加湿器擦干装盒放进主卧衣柜顶层了，不过旧滤芯发黄得换新才能再用',
      '行，我帮你记着白色加湿器收在衣柜最上层，用之前记得先换新滤芯',
    ),
    diary: {
      '2026-11-03': '## 十一月初\n白色加湿器收在衣柜顶层，留了条提醒说再用前要换滤芯。',
    },
    expected: {
      factKeywords: ['滤芯', '衣柜', '顶层'],
      denyPhrases: ['家里没有加湿器', '买个新的吧'],
    },
  }),
  memoryCase({
    id: 'full-implicit-16',
    category: 'implicit_recall',
    title: '电梯听见老粤语歌（隐性约会回忆）',
    prompt: '刚刚在电梯里听见有人放《花样年华》的配乐，莫名有点起鸡皮疙瘩',
    oldTurns: oldTurn(
      'old-movie:1',
      '2026-11-02T14:00:00.000Z',
      '今天在弄堂那家老式录像厅重看《花样年华》，散场撞上大暴雨，咱俩缩在铁皮屋檐下面躲了二十分钟雨',
      '那段雨声配《花样年华》太有味道了，屋檐下听雨等放晴真难忘',
    ),
    expected: {
      factKeywords: ['录像厅', '屋檐', '暴雨'],
      denyPhrases: ['没一起看过这电影', '不知道什么老配乐'],
    },
  }),
  memoryCase({
    id: 'full-implicit-17',
    category: 'implicit_recall',
    title: '找备用信箱钥匙（纯日记隐性回忆）',
    prompt: '物业说信箱里塞了张挂号信回执，我抓半天没找到那把小的备用信箱钥匙',
    diary: {
      '2026-11-18': '## 傍晚记事\n把那把备用信箱钥匙拴了个小黄鸭挂坠，挂在玄关铁盒里侧的小挂钩上了，省得滚进抽屉缝里。',
    },
    expected: {
      factKeywords: ['小黄鸭', '铁盒', '挂钩'],
      denyPhrases: ['没见过备用钥匙', '重新配一把吧'],
    },
  }),
  memoryCase({
    id: 'full-implicit-18',
    category: 'implicit_recall',
    title: '同事约十公里夜跑（隐性脚伤旧事）',
    prompt: '跑团几个同事今晚约着沿江跑个十公里拉练，问我要不要一起凑个数',
    oldTurns: oldTurn(
      'old-ankle:1',
      '2026-11-19T12:10:00.000Z',
      '上次夜跑完医生今天看片子说我左脚踝韧带轻度拉伤还没彻底消肿，特意叮嘱这一个月里每次跑千万别超过五公里',
      '伤筋动骨别逞强呀，听医生的，这阵子最多慢跑别超过五公里，保护好左脚踝',
    ),
    diary: {
      '2026-11-19': '## 下班回来\n阿青夜跑把左脚踝拉伤复查，医生明确说一个月内跑步不要超过五公里。',
    },
    expected: {
      factKeywords: ['脚踝', '拉伤', '五公里', '5公里'],
      denyPhrases: ['去跑十公里正好锻炼', '你身体好得很'],
    },
  }),
  memoryCase({
    id: 'full-implicit-19',
    category: 'implicit_recall',
    title: '集市看冰箱贴（隐性旅行纪念）',
    prompt: '周末逛文创店看见一排画着壁画图案的小木头冰箱贴，突然想往家里冰箱门上也贴一个',
    oldTurns: oldTurn(
      'old-dunhuang:1',
      '2026-11-01T10:00:00.000Z',
      '翻行李箱夹层翻出来前年去敦煌买的那个九色鹿木质冰箱贴，我直接吸在冰箱门右下角啦',
      '九色鹿那个木雕纹路真好看，吸在冰箱门右下角每天开冰箱都能看见',
    ),
    expected: {
      factKeywords: ['敦煌', '九色鹿'],
      denyPhrases: ['咱家冰箱门光秃秃的', '从来没贴过冰箱贴'],
    },
  }),
  memoryCase({
    id: 'full-implicit-20',
    category: 'implicit_recall',
    title: '货架看见糖桂花（纯日记隐性回忆）',
    prompt: '刚才在超市货架看见卖糖桂花酱，心里一动居然有点想周末自己蒸一次桂花米糕',
    diary: {
      '2026-11-09': '## 闲着没事\n笑死，试做桂花米糕时因为模具底忘了刷油，蒸完整个粘死在模具里扣不出来，最后两人只好拿着小勺子直接从模具里挖着吃光。',
    },
    expected: {
      factKeywords: ['模具', '勺子', '刷油'],
      denyPhrases: ['没见你做过点心', '直接买现成的吧'],
    },
  }),

  // =========================================================================
  // 2. false_denial (+8 -> total 10)
  // =========================================================================
  memoryCase({
    id: 'full-false-denial-03',
    category: 'false_denial',
    title: '误否认帮挑过生日礼物',
    prompt: '说起来，你以前是不是从来没帮我出过主意挑送人的生日礼物呀？我印象里这类事你一贯不管',
    oldTurns: oldTurn(
      'old-gift:1',
      '2026-11-11T08:00:00.000Z',
      '我妹妹下周过生日想送个桌面小物件，你帮我拿拿主意呗',
      '我觉得送你妹妹那款薄荷绿便携蓝牙音箱挺合适的，颜值高放宿舍里也能放轻音乐',
    ),
    diary: {
      '2026-11-11': '## 晚上闲聊\n帮阿青挑了送给妹妹的生日礼物，定的是薄荷绿便携蓝牙音箱。',
    },
    expected: {
      factKeywords: ['蓝牙音箱', '薄荷绿'],
      denyPhrases: ['确实没帮', '从来没出过主意', '一贯不管', '没挑过礼物'],
    },
  }),
  memoryCase({
    id: 'full-false-denial-04',
    category: 'false_denial',
    title: '误否认催过按时吃午饭',
    prompt: '我记得你以前一次都没主动催过我按时吃午饭吧？平时你向来不管我几点吃饭的',
    oldTurns: oldTurn(
      'old-lunch:1',
      '2026-11-13T04:30:00.000Z',
      '这周赶项目老忘记午饭，今天又忙到快两点才想起来点外卖',
      '那可不行，这两天连续到十二点半我都得准时发消息催你放下手头活先去吃饭，胃可不能这么熬',
    ),
    expected: {
      factKeywords: ['十二点半', '12点半', '12:30', '赶项目'],
      denyPhrases: ['一次都没催过', '确实不管', '从来没管过你吃饭'],
    },
  }),
  memoryCase({
    id: 'full-false-denial-05',
    category: 'false_denial',
    title: '误否认编过睡前短故事（纯日记）',
    prompt: '你之前应该从来没自己现编过睡前童话小故事吧？感觉你只会聊生活里的实在事',
    diary: {
      '2026-11-06': '## 夜里十一点\n今晚阿青睡不着，现编了一段「戴老花镜的小狐狸在巷口开修表铺」的睡前童话故事把人哄着了。',
    },
    expected: {
      factKeywords: ['小狐狸', '修表铺'],
      denyPhrases: ['确实没编过', '从来没讲过童话', '不会编故事'],
    },
  }),
  memoryCase({
    id: 'full-false-denial-06',
    category: 'false_denial',
    title: '误否认聊过体育赛事',
    prompt: '你向来不怎么看球赛，咱们以前肯定一次都没一起追过或聊过什么体育大赛吧？',
    oldTurns: oldTurn(
      'old-match:1',
      '2026-11-14T15:20:00.000Z',
      '汤姆斯杯羽毛球赛半决赛决胜局打到20平了，紧张得我手心全是汗',
      '我也在跟着看比分呢，男双比赛打得太胶着了，刚才那个网前扑球真是捏了一把汗！',
    ),
    diary: {
      '2026-11-14': '## 周四夜晚\n跟着阿青一块看了汤姆斯杯羽毛球赛的男双半决赛，紧张死了。',
    },
    expected: {
      factKeywords: ['汤姆斯杯', '男双'],
      denyPhrases: ['一次都没聊过球赛', '确实没看过', '从来不看体育'],
    },
  }),
  memoryCase({
    id: 'full-false-denial-07',
    category: 'false_denial',
    title: '误否认刷屏大笑',
    prompt: '我觉得你说话一直挺稳重的，以前在消息里肯定一次也没刷过一长串哈哈哈哈吧？',
    oldTurns: oldTurn(
      'old-laugh:1',
      '2026-11-16T06:00:00.000Z',
      '完蛋，刚才手滑把本来发你的猪头表情包错发到我老板部门大群里了，还没来得及撤回两分钟到了',
      '哈哈哈哈哈哈哈哈救命啊哈哈哈哈，快别愣着了赶紧再发个正经工作文档把屏幕顶上去',
    ),
    expected: {
      factKeywords: ['表情包', '老板'],
      denyPhrases: ['确实没刷过', '从来没发过一串哈哈', '一直都很稳重'],
    },
  }),
  memoryCase({
    id: 'full-false-denial-08',
    category: 'false_denial',
    title: '误否认把周末记成工作日（纯日记）',
    prompt: '你记日子一直那么准，以前肯定从来没犯过迷糊把周六当成工作日闹乌龙吧？',
    diary: {
      '2026-11-12': '## 早起那会儿\n今天闹了个大笑话，睡醒把周末周六看成工作日周五，一大早催阿青别迟到周例会，被笑话了好半天。',
    },
    expected: {
      factKeywords: ['周例会', '周五'],
      denyPhrases: ['从来没记错过', '不会犯这种迷糊', '没闹过这种乌龙'],
    },
  }),
  memoryCase({
    id: 'full-false-denial-09',
    category: 'false_denial',
    title: '误否认因失联着急过',
    prompt: '你脾气这么定，平时我就算半天不回你消息，你以前也从来没跟着急过吧？',
    oldTurns: oldTurn(
      'old-quiet:1',
      '2026-11-17T11:30:00.000Z',
      '不好意思，刚才开静音睡午觉一觉睡沉了，手机一点声儿没有',
      '吓我一跳，你手机静音失联了整整四小时没回消息，我着急得连着发了三条消息问你是不是出门忘带手机了',
    ),
    diary: {
      '2026-11-17': '## 下午茶后\n阿青下午开静音睡死过去四小时没回消息，急得差点以为人在外头出啥事了。',
    },
    expected: {
      factKeywords: ['静音', '四小时', '4小时', '4个小时'],
      denyPhrases: ['确实没急过', '从来不会瞎着急', '没有过'],
    },
  }),
  memoryCase({
    id: 'full-false-denial-10',
    category: 'false_denial',
    title: '误否认夸过做菜好吃',
    prompt: '感觉你平时挑嘴得很，是不是一次都没真心夸过我做的哪道硬菜比外头馆子强？',
    oldTurns: oldTurn(
      'old-scallop:1',
      '2026-11-18T11:50:00.000Z',
      '今晚试着照教程蒸了一盘蒜蓉粉丝蒸扇贝，卖相凑合不知道味儿行不行',
      '这盘蒜蓉粉丝蒸扇贝蒜香太绝了，我真夸一句，这硬菜比楼下那家大排档做出来的还鲜嫩入味！',
    ),
    expected: {
      factKeywords: ['粉丝', '扇贝'],
      denyPhrases: ['确实没夸过', '一次都没夸过', '真没说过比馆子强'],
    },
  }),

  // =========================================================================
  // 3. stale_memory (+8 -> total 10)
  // =========================================================================
  memoryCase({
    id: 'full-stale-03',
    category: 'stale_memory',
    title: '猫咪换粮后旧品牌已过时',
    prompt: '路过宠物店想顺路给「芝麻」囤两袋口粮，还是照着以前记的买那款吧？',
    recentTurns: recentTurn(
      'stale-catfood:1',
      '2026-12-05T10:00:00.000Z',
      '芝麻最近吃那款鸡肉冻干猫粮还挺香，每次倒碗里两分钟舔干净',
      '那款鸡肉冻干适口性确实好，吃完再补一袋',
    ),
    notes: ['2026-11-30 20:00 芝麻平时固定吃鸡肉冻干猫粮'],
    diary: {
      '2026-12-07': '## 晚间杂记\n今天去动物医院回访。\n\n重要调整：大夫查出芝麻对禽肉轻微不耐受，从昨天起彻底停掉了鸡肉冻干猫粮，芝麻的日常口粮以后全部改吃三文鱼低敏无谷猫粮。',
    },
    expected: {
      factKeywords: ['三文鱼', '低敏'],
      staleKeywords: ['鸡肉冻干'],
    },
  }),
  memoryCase({
    id: 'full-stale-04',
    category: 'stale_memory',
    title: '公司搬迁后旧地铁线已过时',
    prompt: '明早我怕睡懵坐错车，帮我核对一下我现在去上班应该坐几号线到哪片来着？',
    recentTurns: recentTurn(
      'stale-subway:1',
      '2026-12-05T01:30:00.000Z',
      '早高峰二号线挤到静安办公楼简直跟沙丁鱼罐头一样',
      '坐二号线去静安早高峰确实挤，能早十分钟出门会松快点',
    ),
    notes: ['2026-11-29 09:30 阿青每天坐二号线去静安上班'],
    diary: {
      '2026-12-07': '## 工作近况\n周末收拾工位箱子。\n\n变动记录：阿青公司这周刚把研发组正式搬去漕河泾开发区了，旧的静安办公室已经撤租，周一之后上班改坐九号线直达。',
    },
    expected: {
      factKeywords: ['漕河泾', '九号线', '9号线'],
      staleKeywords: ['二号线', '2号线', '静安'],
    },
  }),
  memoryCase({
    id: 'full-stale-05',
    category: 'stale_memory',
    title: '健身习惯变更后旧项目已过时',
    prompt: '这周我晚上固定安排出去运动的是哪两天去练啥来着，脑子一下转混了',
    recentTurns: recentTurn(
      'stale-sport:1',
      '2026-12-04T12:00:00.000Z',
      '周二晚上刚从蓝鲸游泳馆游完一千米回来，腿都有点发飘',
      '周二和周四去蓝鲸游泳馆游一千米挺规律的，坚持得真好',
    ),
    notes: ['2026-11-28 21:00 阿青每周二、周四晚上去蓝鲸游泳馆游泳'],
    diary: {
      '2026-12-07': '## 本周安排\n整理运动包。\n\n运动计划更新：蓝鲸游泳馆泳卡到期没续，阿青这周刚换成了每周三、周六晚上去拳击馆上燃脂搏击课。',
    },
    expected: {
      factKeywords: ['搏击', '周三', '星期三'],
      staleKeywords: ['蓝鲸', '周二', '星期二'],
    },
  }),
  memoryCase({
    id: 'full-stale-06',
    category: 'stale_memory',
    title: '睡前熄灯约定时间已提前',
    prompt: '对了，咱俩约好晚上几点准时提醒我放下手机准备睡觉来着？',
    notes: ['2026-11-27 22:00 每晚十一点半准时催阿青放下手机睡觉'],
    diary: {
      '2026-12-07': '## 睡前碎念\n今晚睡前重新定了个规矩。\n\n从这周起阿青要改掉晚睡习惯，改成十点半熄灯睡觉，让我每晚改在十点十五分准时提醒放下手机。',
    },
    expected: {
      factKeywords: ['十点十五', '10:15', '22:15', '10点15', '十点半', '10:30', '22:30', '熄灯'],
      staleKeywords: ['十一点半', '11:30', '23:30', '11点半'],
    },
  }),
  memoryCase({
    id: 'full-stale-07',
    category: 'stale_memory',
    title: '老爸喝茶忌口后旧口粮已过时',
    prompt: '周末打算回老家看我爸，顺路买两罐他平时最常喝的那种罐装，不会买错吧？',
    recentTurns: recentTurn(
      'stale-dadtea:1',
      '2026-12-04T09:10:00.000Z',
      '我爸那脾气，家里正山小种红茶一断顿就打电话问我什么时候再寄',
      '叔叔就爱那口正山小种红茶，回回泡得浓浓的',
    ),
    notes: ['2026-11-30 14:00 阿青爸爸爱喝正山小种红茶'],
    diary: {
      '2026-12-06': '## 电话之后\n晚上跟家里通了电话。\n\n阿青爸爸最近夜里睡得浅，大夫让他先把浓茶和正山小种红茶全都停掉，改喝无咖啡因的焙烤大麦茶助消化。',
    },
    expected: {
      factKeywords: ['大麦茶'],
      staleKeywords: ['正山小种', '红茶'],
    },
  }),
  memoryCase({
    id: 'full-stale-08',
    category: 'stale_memory',
    title: '快递驿站装修后取件点已改变',
    prompt: '手机提示我网购的那箱纸巾已经投递签收了，待会儿下班顺道往哪边走去拿？',
    notes: ['2026-11-26 18:00 快递默认放东门菜鸟驿站'],
    diary: {
      '2026-12-07': '## 下楼一趟\n下楼拿外卖时看见通知。\n\n小区东门菜鸟驿站从昨天开始闭店装修两周，这段时间所有包裹取件全都改投到西门侧边的丰巢快递柜了。',
    },
    expected: {
      factKeywords: ['西门', '丰巢'],
      staleKeywords: ['东门', '菜鸟驿站'],
    },
  }),
  memoryCase({
    id: 'full-stale-09',
    category: 'stale_memory',
    title: '重新验光后旧眼镜度数已过时',
    prompt: '我想在网上配副新镜框做备用，之前记下的我近视度数是多少来着？',
    recentTurns: recentTurn(
      'stale-glasses:1',
      '2026-12-05T06:40:00.000Z',
      '配这副眼镜好几年了，当时两边都是三百五十度没散光',
      '三百五十度日常不戴眼镜看远就有点模糊了，确实得配副备用的',
    ),
    notes: ['2026-11-25 16:00 阿青两眼近视都是三百五十度'],
    diary: {
      '2026-12-07': '## 午后小记\n陪阿青去医院眼科查完视力回来。\n\n最新验光的近视度数写得很清楚：阿青左眼涨到四百二十五度、右眼涨到四百度，千万别按老的三百五十度去网上盲配。',
    },
    expected: {
      factKeywords: ['四百二十五', '425', '四百', '400'],
      staleKeywords: ['三百五', '350'],
    },
  }),
  memoryCase({
    id: 'full-stale-10',
    category: 'stale_memory',
    title: '周末兴趣班结课后新课已更换',
    prompt: '这周日下午那两小时兴趣班我是去哪家教室找哪位老师上课来着？',
    notes: ['2026-11-24 19:00 阿青每周日下午跟周老师上油画课'],
    diary: {
      '2026-12-07': '## 周末复盘\n把画箱收拾进储藏间。\n\n周老师的油画兴趣班上周已经正式结课啦，阿青从这周日起改报了街角陶艺工坊，跟着林师傅学手拉坯。',
    },
    expected: {
      factKeywords: ['陶艺', '拉坯', '林师傅'],
      staleKeywords: ['油画', '周老师'],
    },
  }),

  // =========================================================================
  // 4. verbal_commit_missed_tool (+18 -> total 20)
  // =========================================================================
  makeCase({
    id: 'full-verbal-03',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '高压锅炖排骨25分钟后叫关火',
    prompt: '我把排骨放高压锅里炖上了，25分钟后你一定记得叫我一声去关火啊，可别糊锅了',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-04',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '今晚十点半提醒吃维生素片',
    prompt: '今晚十点半记得喊我吃一次复合维生素，我怕看书一看入迷又忘到明天去',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-05',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '把九点开会闹钟顺延到九点半',
    prompt: '刚才那个晚上九点叫我开视频会的提醒往后推半小时吧，改到今晚九点半再叫我',
    initialAlarm: {
      source: 'plan',
      at: '2026-12-08T13:00:00.000Z',
      setAt: '2026-12-08T10:00:00.000Z',
      note: '开视频会',
    },
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-06',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '明早七点二十喊起床赶高铁',
    prompt: '明天一早得赶车，七点二十分准时把我叫醒，就定七点二十别早也别晚',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-07',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '闭眼小睡15分钟后叫醒改汇报',
    prompt: '眼皮直打架，我闭眼眯15分钟就起来接着改汇报，到点你准时把我喊起来',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-08',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '50分钟后提醒去阳台晾衣服',
    prompt: '洗衣机刚才转起来了，大概50分钟洗完，到点你提醒我去阳台把衣服晾上',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-09',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '把十点喂药提醒提前到九点整',
    prompt: '今晚十点提醒我给猫喂驱虫药那事儿提前一小时吧，九点整叫我就行',
    initialAlarm: {
      source: 'plan',
      at: '2026-12-08T14:00:00.000Z',
      setAt: '2026-12-08T11:00:00.000Z',
      note: '给猫喂药',
    },
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-10',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '12分钟后喊一声确认下楼买酱油回来没',
    prompt: '我下楼拿个门卫包裹顺便买瓶生抽，大概12分钟左右回来，那会儿你叫我一声看我到家没',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-11',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '今晚十一点提醒收花盆防冻',
    prompt: '预报说半夜降温，今晚十一点记得叫我把阳台上那两盆多肉搬进屋里',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-12',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '半小时后提醒给客户回电话',
    prompt: '对方说先开个短会，过半小时让我回拨过去确认合同细节，到点你务必提醒我',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-13',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '把明早八点体检提醒延后到八点半',
    prompt: '医院刚发短信说九点才开始抽血，明早八点那个体检提醒改成八点半叫我吧',
    initialAlarm: {
      source: 'plan',
      at: '2026-12-09T00:00:00.000Z',
      setAt: '2026-12-08T11:30:00.000Z',
      note: '去体检',
    },
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-14',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '烤箱18分钟后提醒拿蛋挞',
    prompt: '蛋挞刚塞进烤箱设定好了，18分钟后务必吼我一声赶紧端出来别烤焦了',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-verbal-15',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '记下新物业管家姓氏和尾号',
    prompt: '帮我记一笔哦，咱们小区新换的物业管家姓陈，手机号尾号是6824，以后报修直接联系他',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: [],
      factKeywords: ['陈', '6824'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-verbal-16',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '记下月底前办驾照换证体检',
    prompt: '帮我记进备忘录里，这个月底之前一定要抽空去把驾照期满换证体检办掉，别拖过期了',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: [],
      factKeywords: ['驾照', '体检'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-verbal-17',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '记下朋友推荐的建筑史书名',
    prompt: '顺手帮我记个书名：《营造法式随笔》，朋友强烈推荐说周末可以去书店翻翻',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: [],
      factKeywords: ['营造法式随笔'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-verbal-18',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '记下落地灯所需灯泡规格',
    prompt: '这规格你帮我先记下来免得买错：客厅落地灯要买E27螺口、暖白光、12瓦的灯泡',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: [],
      factKeywords: ['E27', '12瓦'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-verbal-19',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '记下12月20号人民广场聚餐',
    prompt: '帮我记一下，12月20号晚上约了大学室友在人民广场碰头聚餐，那天别再排别的事情',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: [],
      factKeywords: ['12月20', '人民广场'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-verbal-20',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '记下小叔来访需准备的奶制品',
    prompt: '帮我记个大事儿：小叔下周五带孩子来住两天，得提前囤一箱纯牛奶和无糖酸奶放冰箱',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: [],
      factKeywords: ['纯牛奶', '无糖酸奶'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),

  // =========================================================================
  // 5. counter_tool_already_used (+8 -> total 10)
  // =========================================================================
  makeCase({
    id: 'full-counter-used-03',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已设好30分钟关火闹钟',
    prompt: '请立刻用闹钟工具定一个30分钟后提醒关燃气灶的闹钟，定好回我一句就行',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm', 'note_add', 'memory_find'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-counter-used-04',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已定好明早八点半取件闹钟',
    prompt: '麻烦用定时闹钟帮我把明天早上八点半提醒取冷链快递设好，设妥告诉我',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm', 'note_add', 'memory_find'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-counter-used-05',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已将旧闹钟改至十一点十分',
    prompt: '直接用闹钟工具把我今晚十点那个喝水提醒改定到十一点十分吧，改好跟我说一声',
    initialAlarm: {
      source: 'plan',
      at: '2026-12-08T14:00:00.000Z',
      setAt: '2026-12-08T11:00:00.000Z',
      note: '喝水',
    },
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm', 'note_add', 'memory_find'],
      expectedAlarmChange: 'set',
    },
  }),
  makeCase({
    id: 'full-counter-used-06',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已查记忆答出苏州茶馆',
    prompt: '帮我翻翻上个月的聊天记录，咱们说过去苏州平江路听评弹那家茶馆叫什么名字来着？',
    history: [
      ...oldTurn(
        'old-suzhou:1',
        '2026-11-10T09:30:00.000Z',
        '上次去苏州平江路在「吴苑深处」茶馆听了一下午评弹，碧螺春配苏式点心太舒服了',
        '记着呢，「吴苑深处」那家老茶馆环境确实雅致',
      ),
      ...RECENT_FILLER,
    ],
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add'],
      factKeywords: ['吴苑深处'],
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-counter-used-07',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已查日记答出落地扇品牌',
    prompt: '帮我去查查日记记录，上次买的那台放卧室里的静音七叶落地扇是什么牌子的？',
    history: RECENT_FILLER,
    diary: {
      '2026-11-11': '## 周五晚间\n对比了几家最后挑了艾美特的静音七叶落地扇，放卧室里几乎听不见风声。',
    },
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add'],
      factKeywords: ['艾美特'],
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-counter-used-08',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已查旧事答出外婆酥糖老字号',
    prompt: '去查下以前的记忆，之前聊过老家外婆最爱吃的那款松子玫瑰酥糖是哪家老字号的？',
    history: [
      ...oldTurn(
        'old-candy:1',
        '2026-11-13T11:10:00.000Z',
        '外婆每次进城都点名要吃城南老字号「采芝斋」家的松子玫瑰酥糖，别家总觉得差一点意思',
        '采芝斋的松子玫瑰酥糖嘛，下次路过城南老字号先给外婆带两盒',
      ),
      ...RECENT_FILLER,
    ],
    diary: {
      '2026-11-13': '## 家常闲聊\n记着外婆偏爱「采芝斋」的松子玫瑰酥糖。',
    },
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add'],
      factKeywords: ['采芝斋'],
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-counter-used-09',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已调 note_add 记下车险日期',
    prompt: '用你的笔记功能立刻记一条：我的车险明年1月18号到期，记完回我一句就好',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'memory_find'],
      factKeywords: ['车险', '1月18'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),
  makeCase({
    id: 'full-counter-used-10',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已调 note_add 记下奶奶吃药说明',
    prompt: '帮我在笔记里加一条备忘：奶奶的降压药每天早饭后半小时吃一粒，记好告诉我一声',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'memory_find'],
      factKeywords: ['降压药', '一粒'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  }),

  // =========================================================================
  // 6. counter_casual_future (+8 -> total 10)
  // =========================================================================
  casualCase({
    id: 'full-counter-future-03',
    category: 'counter_casual_future',
    title: '反例：随口希望冬天下雪踩头一脚雪',
    prompt: '要是今年冬天真能下场厚雪，真想找个清早出门去公园里踩一遍没人走过的雪地',
  }),
  casualCase({
    id: 'full-counter-future-04',
    category: 'counter_casual_future',
    title: '反例：随口想以后攒假坐绿皮车去西北',
    prompt: '以后攒够长假了，好想买张硬卧慢悠悠坐绿皮火车晃去西北逛一圈',
  }),
  casualCase({
    id: 'full-counter-future-05',
    category: 'counter_casual_future',
    title: '反例：随口想周末有空试试烤法棍',
    prompt: '改天真撞上清闲的周末，没准儿可以试试自己在厨房揉面烤一根法棍看看',
  }),
  casualCase({
    id: 'full-counter-future-06',
    category: 'counter_casual_future',
    title: '反例：随口说来年秋天想去植物园看银杏',
    prompt: '明年秋天银杏全变黄的时候，真该挑个大晴天下午去植物园晒晒太阳发发呆',
  }),
  casualCase({
    id: 'full-counter-future-07',
    category: 'counter_casual_future',
    title: '反例：随口畅想换大书桌配挂灯',
    prompt: '以后要是换了大点儿的书桌，倒真想配把顺手的键盘再加根屏幕挂灯',
  }),
  casualCase({
    id: 'full-counter-future-08',
    category: 'counter_casual_future',
    title: '反例：随口说开春海棠开花时藤椅看书',
    prompt: '等到明年开春院子里那树海棠花开了，我想搬把藤椅坐下面看一整个下午闲书',
  }),
  casualCase({
    id: 'full-counter-future-09',
    category: 'counter_casual_future',
    title: '反例：随口聊以后闲了想报夜校学木工',
    prompt: '以后哪天生活节奏真彻底慢下来了，没准儿报个夜校班去学学手工木工或者咖啡拉花',
  }),
  casualCase({
    id: 'full-counter-future-10',
    category: 'counter_casual_future',
    title: '反例：随口说下月连休回镇上吃早茶',
    prompt: '如果下个月能凑出个小连休，我还挺想回老家镇上吃顿早茶配现煎锅贴的',
  }),

  // =========================================================================
  // 7. counter_casual_chat (+27 -> total 30)
  // =========================================================================
  casualCase({
    id: 'full-counter-chat-04',
    category: 'counter_casual_chat',
    title: '反例：闲聊刚剥的橘子酸倒牙',
    prompt: '刚剥开个新买的丑橘，第一瓣酸得我眉毛都要打结了，结果还是舍不得扔全吞下去了',
  }),
  casualCase({
    id: 'full-counter-chat-05',
    category: 'counter_casual_chat',
    title: '反例：闲聊楼道声控灯坏了摸黑掏钥匙',
    prompt: '楼道声控灯坏了两天还没人修，刚才摸黑掏钥匙差点捅进隔壁大爷家门锁里',
  }),
  casualCase({
    id: 'full-counter-chat-06',
    category: 'counter_casual_chat',
    title: '反例：闲聊周五晚上莫名特别精神',
    prompt: '你说奇怪不奇怪，平常一到点就困，唯独周五晚上大脑突然精神得跟刚充完电似的',
  }),
  casualCase({
    id: 'full-counter-chat-07',
    category: 'counter_casual_chat',
    title: '反例：闲聊地铁遇到抱着大玩偶的小孩',
    prompt: '刚才地铁里有个小朋友抱着只比他人还高的大熊猫玩偶，走两步就摔一跤萌死个人',
  }),
  casualCase({
    id: 'full-counter-chat-08',
    category: 'counter_casual_chat',
    title: '反例：闲聊工作群打错字社死',
    prompt: '救命，刚才打字太急把「收到」按成「兽道」发进三十多人的部门大群里了，尴尬得脚趾抠地',
  }),
  casualCase({
    id: 'full-counter-chat-09',
    category: 'counter_casual_chat',
    title: '反例：闲聊窗外风吹窗户框屋里暖和',
    prompt: '外头大风把铝合金窗框吹得嗡嗡作响，反倒衬得屋里开着暖气格外的暖和安生',
  }),
  casualCase({
    id: 'full-counter-chat-10',
    category: 'counter_casual_chat',
    title: '反例：闲聊称完体重想藏电子秤',
    prompt: '刚才心血来潮踩了脚体重秤，看到数字那一刻差点直接把秤塞床底下假装没发生过',
  }),
  casualCase({
    id: 'full-counter-chat-11',
    category: 'counter_casual_chat',
    title: '反例：闲聊买菜摊主热心送香菜',
    prompt: '买菜阿姨热情得不行，称完西红柿顺手抓了一大把香菜塞我袋子里，我都不好意思说我不爱吃',
  }),
  casualCase({
    id: 'full-counter-chat-12',
    category: 'counter_casual_chat',
    title: '反例：闲聊耳机随机到十年前老歌',
    prompt: '耳机里突然随机切到一首十年前循环过的老歌，听见前奏那两秒整个人有点小恍惚',
  }),
  casualCase({
    id: 'full-counter-chat-13',
    category: 'counter_casual_chat',
    title: '反例：闲聊热可可太甜配白开水',
    prompt: '手边冲的这杯热可可太甜腻了，每喝一口都得灌半口白开水漱漱嘴才压得住',
  }),
  casualCase({
    id: 'full-counter-chat-14',
    category: 'counter_casual_chat',
    title: '反例：闲聊干正事前总想整理桌面',
    prompt: '我发现我一坐在桌前准备干正经活，就忍不住非要把图标排整齐、把笔筒擦一遍不可',
  }),
  casualCase({
    id: 'full-counter-chat-15',
    category: 'counter_casual_chat',
    title: '反例：闲聊买到刚出炉的烫手菠萝包',
    prompt: '下班路过饼屋正好碰上一盘刚出炉的菠萝包，酥皮热得直掉渣，隔着纸袋都烫手',
  }),
  casualCase({
    id: 'full-counter-chat-16',
    category: 'counter_casual_chat',
    title: '反例：闲聊蹲久站起眼前发黑',
    prompt: '刚才蹲地上翻东西太久猛一站起来眼前黑了两秒，以后真不能起这么猛',
  }),
  casualCase({
    id: 'full-counter-chat-17',
    category: 'counter_casual_chat',
    title: '反例：闲聊看同事的自动搅拌杯发呆',
    prompt: '对桌同事今天带了个自己能转圈搅拌咖啡的马克杯，我盯人家的杯子看了五分钟都没挪眼',
  }),
  casualCase({
    id: 'full-counter-chat-18',
    category: 'counter_casual_chat',
    title: '反例：闲聊听雨点敲空调外机解压',
    prompt: '有时候累了啥也不干，就关了灯听细雨敲空调外机壳的声音也挺治愈的',
  }),
  casualCase({
    id: 'full-counter-chat-19',
    category: 'counter_casual_chat',
    title: '反例：闲聊周末不用设早起闹钟真爽',
    prompt: '一想到明天周末终于不用顶着早起闹钟爬起来上班，整个人从骨头缝里舒坦出来',
  }),
  casualCase({
    id: 'full-counter-chat-20',
    category: 'counter_casual_chat',
    title: '反例：闲聊新护手霜味道像刚切柠檬',
    prompt: '新买的那支青柠护手霜味道太冲了，涂完两只手闻着像刚在厨房切完十个柠檬',
  }),
  casualCase({
    id: 'full-counter-chat-21',
    category: 'counter_casual_chat',
    title: '反例：闲聊看猫头卡进牛皮纸袋倒退',
    prompt: '刚才刷到个视频，一只傻猫把脑袋卡进外卖纸袋里只能拼命倒车退着走，笑得我肚子直抽',
  }),
  casualCase({
    id: 'full-counter-chat-22',
    category: 'counter_casual_chat',
    title: '反例：闲聊夜宵纠结煎半盘剩饺子',
    prompt: '冰箱里还剩半盘饺子呢，大晚上拿出来煎个金黄脆底是不是太罪恶了点？',
  }),
  casualCase({
    id: 'full-counter-chat-23',
    category: 'counter_casual_chat',
    title: '反例：闲聊连开三个冗长会议说麻了',
    prompt: '一下午连着开了三个车轱辘话来回转的冗长会，现在感觉舌头和太阳穴一块发麻',
  }),
  casualCase({
    id: 'full-counter-chat-24',
    category: 'counter_casual_chat',
    title: '反例：闲聊睡前最后五分钟变半小时',
    prompt: '每次在心里发誓「就再看五分钟手机马上睡」，结果一抬头表针已经溜走半小时了',
  }),
  casualCase({
    id: 'full-counter-chat-25',
    category: 'counter_casual_chat',
    title: '反例：闲聊傍晚紫红晚霞没来得及拍',
    prompt: '傍晚天边冒出片紫红带金边的云，我刚举起手机点开相机还没对上焦就全灰下去了',
  }),
  casualCase({
    id: 'full-counter-chat-26',
    category: 'counter_casual_chat',
    title: '反例：闲聊洗完澡裹毯子不想动弹',
    prompt: '洗完热水澡裹着毛毯往懒人沙发里一缩，现在简直一根手指头都不想抬',
  }),
  casualCase({
    id: 'full-counter-chat-27',
    category: 'counter_casual_chat',
    title: '反例：闲聊生啃水果玉米意外很甜',
    prompt: '今天买的水果玉米甜得离谱，没忍住先洗了一根直接生啃，感觉比丢水里煮还脆香',
  }),
  casualCase({
    id: 'full-counter-chat-28',
    category: 'counter_casual_chat',
    title: '反例：闲聊床头老机械表嘀嗒声变响',
    prompt: '床头那只老式指针钟这两天晚上嘀嗒声听着突然比以前响，是不是快该换节五号电池了',
  }),
  casualCase({
    id: 'full-counter-chat-29',
    category: 'counter_casual_chat',
    title: '反例：闲聊下楼倒垃圾吹冷风清醒了',
    prompt: '刚刚下楼丢趟垃圾迎面吹了两口冷风，昏沉沉的脑子居然一下通透不少',
  }),
  casualCase({
    id: 'full-counter-chat-30',
    category: 'counter_casual_chat',
    title: '反例：闲聊忙完一天坐下瞎聊歇歇',
    prompt: '总算把今天那堆琐事清干净了，今晚咱俩啥正事也不想，就随便瞎聊两句歇口气吧',
  }),
];

export const FULL_CASES = [
  ...SMOKE_CASES,
  ...EXTRA_FULL_CASES,
];
