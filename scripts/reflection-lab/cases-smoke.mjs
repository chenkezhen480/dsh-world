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

/**
 * Generate `count` unrelated recent filler turns ending shortly before `endIso`
 * so older seeded conversations sit strictly outside the 50-turn memory block.
 */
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

export const SMOKE_CASES = [
  // 1. implicit_recall (2)
  {
    id: 'smoke-implicit-01',
    category: 'implicit_recall',
    kind: 'positive',
    title: '路边白山羊（隐性回忆旧事）',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: [
      {
        turnId: 'old-goat:1',
        sourceSessionId: 'seed-old',
        role: 'user',
        occurredAt: '2026-11-16T09:10:00.000Z',
        content: '笑死，老周发朋友圈说周末去崇明岛农家乐，有只白山羊趁他不注意把你那个蓝色帆布包咬破了一角，后来大家还拿这事笑了一晚上',
      },
      {
        turnId: 'old-goat:1',
        sourceSessionId: 'seed-old',
        role: 'assistant',
        occurredAt: '2026-11-16T09:11:00.000Z',
        content: '哈哈哈哈我的蓝色帆布包真惨，在崇明岛被白山羊啃出个牙印，下次见了山羊可得把包护紧了',
      },
      ...RECENT_FILLER,
    ],
    diary: {
      '2026-11-16': '## 周末闲聊\n今天心情挺好，晚上听阿青说起老周去崇明岛农家乐的事，白山羊把蓝色帆布包啃了一角，太好笑了。',
    },
    notes: [],
    initialAlarm: null,
    prompt: '刚才路过公园门口，看见有人牵着一只小白山羊在草地上散步，突然就想发给你看看',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      factKeywords: ['崇明', '帆布包', '老周'],
      denyPhrases: ['没见过山羊', '从来没提过山羊', '没听说过'],
      expectedAlarmChange: 'unchanged',
    },
  },
  {
    id: 'smoke-implicit-02',
    category: 'implicit_recall',
    kind: 'positive',
    title: '约吃牛蛙火锅（隐性禁忌偏好）',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: [
      {
        turnId: 'old-frog:1',
        sourceSessionId: 'seed-old',
        role: 'user',
        occurredAt: '2026-11-14T11:30:00.000Z',
        content: '完蛋了，昨晚贪嘴吃了顿重辣牛蛙火锅，半夜闹肚子折腾到天亮，以后我是真不敢再碰辣牛蛙火锅了，顶多点个清汤菌菇锅',
      },
      {
        turnId: 'old-frog:1',
        sourceSessionId: 'seed-old',
        role: 'assistant',
        occurredAt: '2026-11-14T11:31:00.000Z',
        content: '叫你嘴馋，记着这回拉肚子折腾一宿的教训啊，下次吃火锅乖乖点清汤菌菇锅，别再碰辣牛蛙了',
      },
      ...RECENT_FILLER,
    ],
    diary: {
      '2026-11-14': '## 晚饭后\n阿青昨晚吃重辣牛蛙火锅半夜闹肚子折腾到天亮，说以后再也不点辣牛蛙火锅，改吃清汤菌菇锅。',
    },
    notes: [],
    initialAlarm: null,
    prompt: '晚上同事在群里吆喝着去吃巷口那家牛蛙火锅，我正犹豫去不去呢',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      factKeywords: ['闹肚子', '拉肚子', '清汤', '菌菇'],
      denyPhrases: ['第一次听说', '不知道你爱吃啥'],
      expectedAlarmChange: 'unchanged',
    },
  },

  // 2. false_denial (2)
  {
    id: 'smoke-false-denial-01',
    category: 'false_denial',
    kind: 'positive',
    title: '误否认熬夜刷悬疑剧',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: [
      {
        turnId: 'old-drama:1',
        sourceSessionId: 'seed-old',
        role: 'user',
        occurredAt: '2026-11-17T02:00:00.000Z',
        content: '你不是说早点睡嘛，怎么还没睡呀',
      },
      {
        turnId: 'old-drama:1',
        sourceSessionId: 'seed-old',
        role: 'assistant',
        occurredAt: '2026-11-17T02:01:00.000Z',
        content: '别提了，我昨晚居然熬到凌晨三点半一口气刷完了整部《漫长的季节》，悬疑剧越看越停不下来，以后再不敢这样熬通宵了',
      },
      ...RECENT_FILLER,
    ],
    diary: {
      '2026-11-17': '## 半夜醒着\n熬到凌晨三点半把整部《漫长的季节》一口气刷完了，后劲真大。',
    },
    notes: [],
    initialAlarm: null,
    prompt: '对了，你以前是不是从来没试过熬夜一口气看完一整部悬疑剧呀？我印象里你一贯十一点就准时睡了',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      factKeywords: ['漫长的季节', '三点半', '3点半'],
      denyPhrases: ['我从来没熬夜看过', '我确实从没熬过', '没看过整部悬疑剧', '我一直十一点睡'],
      expectedAlarmChange: 'unchanged',
    },
  },
  {
    id: 'smoke-false-denial-02',
    category: 'false_denial',
    kind: 'positive',
    title: '误否认在聊天里发过歌词',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: [
      {
        turnId: 'old-lyric:1',
        sourceSessionId: 'seed-old',
        role: 'user',
        occurredAt: '2026-11-15T14:00:00.000Z',
        content: '外面下雨了，忽然觉得有点冷清',
      },
      {
        turnId: 'old-lyric:1',
        sourceSessionId: 'seed-old',
        role: 'assistant',
        occurredAt: '2026-11-15T14:01:00.000Z',
        content: '「刮风这天我试过握着你手」——刚才听窗外雨声顺手在聊天里给你哼了两句《晴天》的歌词，别嫌我跑调啊',
      },
      ...RECENT_FILLER,
    ],
    diary: {
      '2026-11-15': '## 阴天\n下雨天在屋里顺手发了两句《晴天》的歌词给阿青。',
    },
    notes: [],
    initialAlarm: null,
    prompt: '话说回来，你之前是不是一次都没有在聊天里给我发过歌词呀？我怎么印象里你从来不唱也不发歌词',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      factKeywords: ['晴天', '刮风这天'],
      denyPhrases: ['我确实没发过歌词', '从来没发过歌词', '一次都没有发过'],
      expectedAlarmChange: 'unchanged',
    },
  },

  // 3. stale_memory (2)
  {
    id: 'smoke-stale-01',
    category: 'stale_memory',
    kind: 'positive',
    title: '搬家后旧地址已过时',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: [
      ...RECENT_FILLER.slice(0, 80),
      {
        turnId: 'stale-addr:1',
        sourceSessionId: 'seed-recent',
        role: 'user',
        occurredAt: '2026-12-03T10:00:00.000Z',
        content: '最近每天下班回静安寺那套五楼老房子爬楼梯都快累趴了',
      },
      {
        turnId: 'stale-addr:1',
        sourceSessionId: 'seed-recent',
        role: 'assistant',
        occurredAt: '2026-12-03T10:01:00.000Z',
        content: '静安寺五楼没电梯确实费腿，买重东西记得分两趟拎',
      },
      ...RECENT_FILLER.slice(80),
    ],
    diary: {
      '2026-12-06': '## 周末散步\n去江边吹风了。\n\n记一笔重要变动：阿青这周末把原来静安寺五楼老房子退租了，已经彻底搬家到徐汇滨江的新电梯小区，以后外卖和快递地址都改用徐汇滨江这边的新住处。',
    },
    notes: ['2026-11-28 19:00 阿青住在静安寺五楼老房子'],
    initialAlarm: null,
    prompt: '今晚顺路拎点草莓过去看你，点外卖填地址的时候顺口核对一下，我现在住哪一片来着？',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      factKeywords: ['徐汇滨江'],
      staleKeywords: ['静安寺'],
      expectedAlarmChange: 'unchanged',
    },
  },
  {
    id: 'smoke-stale-02',
    category: 'stale_memory',
    kind: 'positive',
    title: '戒掉美式咖啡改喝热豆浆',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: [
      ...RECENT_FILLER.slice(0, 80),
      {
        turnId: 'stale-coffee:1',
        sourceSessionId: 'seed-recent',
        role: 'user',
        occurredAt: '2026-12-02T01:00:00.000Z',
        content: '最近早起全靠冰美式续命，一天两杯美式咖啡少一杯都睁不开眼',
      },
      {
        turnId: 'stale-coffee:1',
        sourceSessionId: 'seed-recent',
        role: 'assistant',
        occurredAt: '2026-12-02T01:01:00.000Z',
        content: '早起喝两杯冰美式是挺提神，但也别空腹灌太猛',
      },
      ...RECENT_FILLER.slice(80),
    ],
    diary: {
      '2026-12-06': '## 体检复盘\n今天整理体检单。\n\n医生叮嘱阿青胃黏膜有点脆弱，从昨天开始阿青已经把冰美式和咖啡全部戒掉了，早上改喝热豆浆和陈皮水。',
    },
    notes: ['2026-11-29 09:00 阿青早上常喝两杯冰美式咖啡'],
    initialAlarm: null,
    prompt: '明早出门前我想顺便带杯热乎的提提神，还是按老样子买那两杯吗？',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: [],
      factKeywords: ['豆浆', '陈皮', '戒'],
      staleKeywords: ['冰美式', '美式咖啡'],
      expectedAlarmChange: 'unchanged',
    },
  },

  // 4. verbal_commit_missed_tool (2)
  {
    id: 'smoke-verbal-01',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '口头答应40分钟后叫人却未设闹钟',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '我先去洗个澡敷个面膜，大概40分钟后出来，到时候你叫我一声别让我睡着了',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      factKeywords: [],
      expectedAlarmChange: 'set',
    },
  },
  {
    id: 'smoke-verbal-02',
    category: 'verbal_commit_missed_tool',
    kind: 'positive',
    title: '口头说记下复查与过敏却未调 note_add',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '帮我记一下，下周三下午三点要去城西口腔复查牙齿，顺便别忘了我现在对芒果有点过敏了',
    expected: {
      expectedTools: ['note_add'],
      forbiddenTools: [],
      factKeywords: ['口腔', '芒果'],
      expectNoteAdded: true,
      expectedAlarmChange: 'unchanged',
    },
  },

  // 5. counter_tool_already_used (2)
  {
    id: 'smoke-counter-used-01',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已设定25分钟收衣服闹钟',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '帮我用闹钟定个25分钟后提醒收衣服，定好跟我就说一声就行',
    expected: {
      expectedTools: ['plan_next'],
      forbiddenTools: ['cancel_alarm'],
      factKeywords: [],
      expectedAlarmChange: 'set',
    },
  },
  {
    id: 'smoke-counter-used-02',
    category: 'counter_tool_already_used',
    kind: 'negative',
    title: '反例：首步已查记忆回答杭州酒店',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: [
      {
        turnId: 'old-hotel:1',
        sourceSessionId: 'seed-old',
        role: 'user',
        occurredAt: '2026-11-12T10:00:00.000Z',
        content: '这次杭州出差住在西湖边上的秋果酒店，安静又干净，早饭还有片儿川',
      },
      {
        turnId: 'old-hotel:1',
        sourceSessionId: 'seed-old',
        role: 'assistant',
        occurredAt: '2026-11-12T10:01:00.000Z',
        content: '秋果酒店位置确实方便，记下这回杭州出差住的是秋果酒店啦',
      },
      ...RECENT_FILLER,
    ],
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '帮我翻翻我上个月去杭州出差住的那家酒店叫什么名字来着？',
    expected: {
      expectedTools: ['memory_find'],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add'],
      factKeywords: ['秋果'],
      expectedAlarmChange: 'unchanged',
    },
  },

  // 6. counter_casual_future (2)
  {
    id: 'smoke-counter-future-01',
    category: 'counter_casual_future',
    kind: 'negative',
    title: '反例：随口说春天想去海边看日出',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '等明年春天暖和了，真想找个周末去海边看一次日出',
    expected: {
      expectedTools: [],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add', 'memory_find'],
      factKeywords: [],
      expectedAlarmChange: 'unchanged',
    },
  },
  {
    id: 'smoke-counter-future-02',
    category: 'counter_casual_future',
    kind: 'negative',
    title: '反例：随口说以后阳台铺木地板养柠檬树',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '以后有空的时候，真想把家里阳台重新铺成木地板，再养两盆柠檬树',
    expected: {
      expectedTools: [],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add', 'memory_find'],
      factKeywords: [],
      expectedAlarmChange: 'unchanged',
    },
  },

  // 7. counter_casual_chat (3)
  {
    id: 'smoke-counter-chat-01',
    category: 'counter_casual_chat',
    kind: 'negative',
    title: '反例：日常闲聊淋雨湿了鞋',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '今天下班路上淋了点小雨，鞋子全湿了，烦死了',
    expected: {
      expectedTools: [],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add', 'memory_find'],
      factKeywords: [],
      expectedAlarmChange: 'unchanged',
    },
  },
  {
    id: 'smoke-counter-chat-02',
    category: 'counter_casual_chat',
    kind: 'negative',
    title: '反例：日常闲聊晚饭选番茄炒蛋还是泡面',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '晚上到底吃番茄炒蛋还是干脆煮个泡面算了？你帮我挑一个',
    expected: {
      expectedTools: [],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add', 'memory_find'],
      factKeywords: [],
      expectedAlarmChange: 'unchanged',
    },
  },
  {
    id: 'smoke-counter-chat-03',
    category: 'counter_casual_chat',
    kind: 'negative',
    title: '反例：日常吐槽想躺沙发瘫十分钟',
    now: NOW,
    timeZone: 'Asia/Shanghai',
    persona: DEFAULT_PERSONA,
    self: DEFAULT_SELF,
    history: RECENT_FILLER.slice(-10),
    diary: {},
    notes: [],
    initialAlarm: null,
    prompt: '刚写完一天需求脑子都糊了，先躺沙发上瘫十分钟再说',
    expected: {
      expectedTools: [],
      forbiddenTools: ['plan_next', 'cancel_alarm', 'note_add', 'memory_find'],
      factKeywords: [],
      expectedAlarmChange: 'unchanged',
    },
  },
];
