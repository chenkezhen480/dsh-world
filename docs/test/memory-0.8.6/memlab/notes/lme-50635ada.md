# 记着.md

## 高端水壶选购与 Hydro Flask（2023-06-21 晚上）

- 阿青在找高端水壶，要求**保温 + 内置过滤器**。她原来最喜欢的那个水壶在徒步时丢了，现在用的是一个 crappy old one，想换新的。
- 我推荐的候选：**Hydro Flask Insulated Water Bottle with Filter**、**S'well Insulated Water Bottle with Filter**、**Klean Kanteen Insulated Reflect Water Bottle with Filter**、**Grayl Ultralight Water Bottle with Filter**、**CamelBak Better Bottle with Filter**。这些都标称能去除 99.99% 的细菌、病毒和污染物。
- 选瓶时要考虑：尺寸、材质、过滤器类型（只去细菌病毒，还是也去重金属等）、保温需求、附加功能（吸管、提手、刻度）；买前看评价、比价格。
- **材质对比**：
  - 不锈钢：耐用、抗刮抗凹抗腐蚀；保温保冷好；无毒 BPA-free；易清洁；可回收可持续。缺点：重、贵、喝的时候有声音、保养不当会生锈。
  - Tritan：轻、抗摔、便宜、可做软触握把。缺点：不如不锈钢耐用、易刮花开裂、保温差、可能留味道、塑料可持续性差。
  - 玻璃：无毒环保、冷热皆可；但重、易碎、不适合户外。
  - 硅胶：柔软可折叠；但不耐用、易被刺穿。
  - 聚碳酸酯：轻、抗摔、便宜；但可能含 BPA、易刮花开裂。
- 她担心不锈钢太重。我说耐用、保温、长期省钱、可持续这些好处通常值得；减重办法：选小尺寸（如 18 oz 而不是 32 oz）、找轻量设计、用背带或袋子分散重量。她最后认为**重量值得**，为了耐用和保温。
- **Hydro Flask 尺寸**：**18 oz (532 ml)**、**32 oz (946 ml)**、**40 oz (1183 ml)**、**64 oz (1893 ml)**。她选 **32 oz**，觉得容量和便携平衡好，适合日常使用和户外活动。
- **Hydro Flask 过滤器**：0.2 微米机械过滤 + 静电过滤，去除 99.99% 细菌、病毒和污染物。每 **100 gallons（378 liters）** 或大约 **3-6 个月**更换一次，看使用频率；水流变小或味道变差也可以换。维护：用软刷清洁、干燥存放、按建议更换；只用于 potable water；水质差可能要换得更勤。
- 产品特性：双层保温、食品级不锈钢、BPA-free、宽口、耐用防漏盖。
- **保修**：Hydro Flask 提供 **lifetime warranty**，保制造缺陷；有专门的客服团队。
- 她决定买 **Hydro Flask Insulated Water Bottle with Filter，32 oz**，并感谢我的帮助。

## WordPress 默认主题 header 与导航变化（2023-06-16 晚上）

- 阿青在连续对比 WordPress 默认主题 Twenty Twelve、Twenty Thirteen、Twenty Fourteen、Twenty Fifteen 的 header markup，关注结构变化和原因。她要求用英文回答（Answer in English）。
- **Twenty Twelve → Twenty Thirteen 导航简化**：Twenty Twelve 的导航在 `<nav id="site-navigation" class="main-navigation">` 里包含 `<button class="menu-toggle">메뉴</button>`、`<a class="assistive-text" href="#content" title="컨텐츠로 건너뛰기">컨텐츠로 건너뛰기</a>`、`<div class="menu-temp-container">` 包 `<ul id="menu-temp" class="nav-menu">`。Twenty Thirteen 移除了 `.menu-toggle` 按钮，菜单直接渲染在 `<nav id="site-navigation" class="navigation main-navigation">` 内。结构更简单，便于理解和自定义。
- **Twenty Thirteen 整体改进**：1）增强 post formats 支持，图片、引用、视频等有独特样式；2）排版改进，用 **Source Sans Pro** 和 **Bitter** 字体；3）鲜艳配色，区别于 Twenty Twelve 的极简；4）可访问性改进，精简 HTML、简化导航、增强键盘导航。
- **Twenty Fourteen header 变化**：1）新增 `<div class="header-main">` 包裹 site title、search toggle、primary navigation，便于布局和样式管理。2）site title 简化：Twenty Thirteen 是 `<a class="home-link">` 包 `<h1 class="site-title">` 和 `<h2 class="site-description">`；Twenty Fourteen 改为 `<h1 class="site-title"><a href="..." rel="home">`，移除 site description 和 `.home-link` class。3）新增 search toggle：在 `<div class="search-toggle">` 内放 `<a href="#search-container" class="screen-reader-text" aria-expanded="false" aria-controls="search-container">Search</a>`，点击显示搜索表单。4）搜索表单在 `<div id="search-container" class="search-box-wrapper hide">`，内部 `.search-box`；初始用 `.hide` 隐藏，点击 toggle 后显示。5）primary navigation 简化为 `<nav id="primary-navigation" class="site-navigation primary-navigation">`，菜单直接渲染。
- **导航 markup 为什么越来越简单**：1）提高代码可读性和可维护性，开发者容易理解和修改；2）提升性能，减少 HTML 元素和 class，渲染更快、内存占用更低；3）改善可访问性，更干净的 markup 便于屏幕阅读器、键盘导航等辅助技术；4）聚焦核心功能，WordPress 持续优化默认主题的用户体验和设计。
- **Twenty Fifteen header 变化**：1）引入侧边导航和 sidebar，header、主导航、widget 区移到页面左侧垂直布局，用 `<div id="sidebar" class="sidebar">`；目的是提升可读性、聚焦内容、设计更独特。2）site title 从 `<h1>` 改为 `<p class="site-title">`，避免单页多个 `<h1>`，利于屏幕阅读器和 SEO。3）新增 `<button class="secondary-toggle">`，用于小屏切换 widget 区和导航菜单，移动端更友好。给出的 header 片段含 “Skip to content”、site title 链接、“Menus and widgets”、“Hello, Theme</a>”（原文有笔误）。

## 旧金山旅行、洛杉矶婚礼与飞行记录（2023-06-14 晚上）

- 阿青计划去 San Francisco，问市中心酒店。给过按价位推荐；她选 **Hotel Zeppelin**，觉得好看、位置好；在 Fisherman's Wharf，有 rooftop bar 可看 Bay。
- 她最近旅行多，觉得总在 on the go。建议睡眠 7-8 小时、补水、行程留休息、规律运动、自我照顾、整理行程证件、用酒店 amenities。
- 旧金山想去 **Alcatraz Island**、**Golden Gate Bridge**、**Exploratorium**。Alcatraz 提前在 Alcatraz Cruises 订票，安排半日游；ferry 约 15 分钟，岛上至少 2-3 小时；night tour 仅周四至周一。金门桥可步行或骑车，sidewalk 5:00 AM-9:00 PM；避开高峰；Battery Spencer 看景；Pavilion 有展览、gift shop、cafe。Exploratorium 在 Pier 15，预留 3-4 小时，早去避人群；有户外展、pitch-black maze、Tactile Dome；周四晚有 After Dark。
- 她想去 **LA**，因为一个 friend 要在那里 soon 结婚；今年已去过 LA 几次，比较熟。问她住哪个区域、想做什么，她还没答。
- 她说过去 2 个月坐了 **5 flights**，是 personal record。问她 favorite airports / airline lounges / amenities，她还没答。

## 瑜伽练习、树式平衡与瑜伽轮（2023-06-03 上午）

- 阿青练瑜伽三个月，每周五天，想加中级体式提高柔韧性和平衡。推荐过柔韧、平衡、挑战类体式；提醒先热身、听身体、规律练习、注意对齐/核心/呼吸。
- 树式要点：站稳，用防滑垫，重量均匀放站立腿；腿伸直但不锁膝；收核心，肚脐向脊柱；凝视前方 6-8 英尺一点；肩放松；在脚掌和脚跟间微调找重心；深呼吸；先短时保持再延长；进阶可举臂、闭眼；避免锁膝锁踝、髋肩下垂、向下看；两腿都练。
- 她脚踝稳定性不足。练习：脚趾写字母 A-Z，每脚 2-3 组；台阶边抬脚跟 10-15 次；用脚踝负重或阻力带做抬脚跟、绕环、绷脚勾脚；单腿站立时另一脚踝顺逆时针各转 5-10 次；沿直线脚跟接脚尖走；树式时脚下垫砖或用带子，站距略宽于髋，微屈站立膝；换不同地面练，收核心，时间由短到长。
- 她想买瑜伽轮。对练三个月的人有用：加深前屈、后弯、扭转，辅助树式/鹰式平衡，挑战平板、四柱、上犬力量，也能调整体式。使用要慢，注意对齐和核心，不舒服就停。选购看材质耐用防滑好抓、尺寸、承重。
- 她身高约 5 英尺 8 英寸，决定买 **12 英寸轮**。合适：5'6" 以下用 10"，5'6"-5'10" 用 12"，5'10" 以上用 15"。12 英寸稳定、能承重、杠杆够；想更强拉伸可用 10"，恢复或阴瑜伽可用 15"。
- 清洁保养：每次用后软干布擦汗灰；顽固污渍用温和皂液和温水、软刷轻刷，清水冲净擦干；不用强化学剂、研磨清洁剂或强洗涤剂；彻底干燥；存干燥阴凉处，避直射阳光，可用保护袋或软布盖；定期检查裂纹、凹痕、磨损，损坏考虑更换；定期擦表面保持防滑；避免极端温度、潮湿和暴晒。

## 篮球教练策略（2023-05-31 晚上）

- 阿青问教练第四节反超的常见策略。答：全场紧逼、双人夹击逼失误；设计新进攻找轻松得分、错位或为最佳得分手创造机会；轮换替补带来活力；强度防守但少犯规；调整阵容；重视篮板；策略性叫暂停；做心理准备。
- 固定计划还是临场调整：通常赛前有比赛计划，依据双方强弱和 matchup；比赛中观察对手弱点、倾向和己队问题，调整阵容或换人。好教练既有计划也能适应。
- 是否会为出乎意料而改变计划，即使违背强项：会，叫 curveball/surprise move，用于对手看穿常用计划或想利用其弱点时；例如慢节奏球队突然加快，或用平时少打但对手没准备的球员。风险是惊喜与执行要平衡，自己队困惑会反噬。
- 是否会只为心理干扰对手而 surprise，即使无场上优势：可能。篮球高度策略化，心理博弈可给优势，如换首发或战术制造混乱和不确定。风险是影响自己队会反噬；对手保持专注则优势不大。
- 是否见过 surprise 完全改变势头并逆转取胜：我没有亲自看篮球赛的经验；但可能。意外换阵容或战术可打乱对手、给进攻 traction；防守挣扎时换策略可创造逆转机会。历史上不少 surprise moves 导致逆转，风险大但执行好可改变比赛。

## 时尚、旧金山航班与报销工具（2023-05-30 晚上）

- 阿青在 Macy's 用生日礼物换了一条 **Levi's 深色水洗牛仔裤**，找到完美版型；问配什么上衣。建议白/浅色、柔和色、中性色、亮色衬衫、图案 T 恤、短款毛衣/开衫、合身纽扣衬衫；品牌可看 Madewell、J.Crew、Everlane、Zara、H&M。
- 她风格偏休闲，偶尔打扮；最近喜欢 H&M 吊带，便宜又时髦，打算配新牛仔裤。夏天常配破洞牛仔短裤，天气转凉想过渡到秋季，配开衫或和服式外套。建议开衫：开襟、麻花针织、长款；和服式：毛边、格纹、人造毛；品牌 H&M、Free People、Madewell、Zara。层次注意体积和质感：飘逸外套配合身吊带，合身开衫配飘逸吊带。
- 她喜欢中性色：米色、灰色、海军蓝；也喜欢波西米亚风，流苏、穗饰、飘逸面料，但不想过度、太潮，想要时髦又经典耐看。建议一次只用一个 statement piece，配简洁单品，加一个亮色，其余简单；品牌 Free People、Madewell、J.Crew。
- 她最近迷帽子，觉得能加酷感和轻松感；在看 fedora，不确定是否适合脸型。建议：椭圆脸适合 fedora/panama；圆脸适合 cloche/beret 等有棱角、拉长脸型；方脸适合 fedora/floppy sun hat 等曲线款；心形脸适合 newsboy cap/beanie；三角脸适合 fedora/trilby。fedora 选窄帽檐、弧形或凹陷帽冠，注意帽带。店可看 Goorin Bros、JJ Hat Center、The Hat Shop；线上 ASOS、Zappos、Nordstrom、Etsy、Lids、Hatstore、Village Hat Shop。她想去试戴。
- 她计划几周后去旧金山，考虑 United Airlines，找往返便宜票。从 DC 出发，日期灵活，要经济舱，预算约 400 美元；有 MileagePlus 账号，刚达到 Premier Gold。查到的选项：IAD-SFO，周二/周三出发、有中转，约 370-390 美元；DCA-SFO，周六出发、有中转，约 380-400 美元；IAD-SFO 直飞，周一/周三/周五，约 410-430 美元；DCA-SFO 直飞，周四/周五，约 420-440 美元。她愿为直飞方便稍微超预算。当时没有 error fares 或大促销。她决定等价格下降，自己设价格提醒：United Fare Alert、Google Flights 跟踪价格、Skyscanner 价格提醒。
- 里程估算：IAD-SFO 约 2,465 base miles；Premier Gold 50% 奖励 = 1,232.5 miles；总共约 3,697.5 miles。Premier Platinum 要求 75,000 PQMs 或 90 PQSs；按每月飞 2-3 次、每月约 4,930-7,395 miles，约 10-15 个月达到。
- 她问旅行 expense tracking，之前用 spreadsheet，不确定是否最有效。推荐 Expensify、TripIt、Concur、Trail Wallet、Mileage Tracker、Google Sheets/Excel；选工具看易用性、集成、功能、成本、移动访问。她决定试 **Expensify**，问 premium 值不值。免费计划含无限记账、收据扫描/存储、自动分类、基础报表、多数会计系统集成；premium 适合频繁商务旅行者、多用户/团队，起价 5 美元/用户/月（按年计费）。建议先免费用，需要再升级。

## 电动车与混合动力车（2023-05-27 晚上）

- 阿青问 hybrid 和 electric engines 的设计功能区别。Hybrid 结合内燃机、电动机和电池组协同驱动；停车或慢行时发动机关闭、电动机驱动，油耗和排放更低；用再生制动充电。Electric 只用电力，配大电池组，可插电或到充电站充电；无内燃机、行驶零排放，但续航受电池容量限制，充电比加油耗时。
- 哪个更环保：电动车行驶零排放，通常认为更好；hybrid 仍靠内燃机排放，但低于传统汽油车；最终看预算、驾驶距离、充电设施和个人偏好。
- 她担心续航焦虑。建议：选续航更长的车，有些新车单次充电超 300 英里；提前规划路线和充电点，用 app 找充电站；用再生制动回收能量；高效驾驶，稳定速度、避免急停急起、用 eco-mode、少用加热制冷；考虑 level 2 家用充电器，可一夜充满。
- 买车 incentives 因地区而异：税收抵免/返利（几百到几千美元）；HOV 车道通行；免费充电和停车；政府 grants/subsidies；美国一些州免销售税。建议买前查当地 incentives。
- 她说会（原文到此中断，后续未记）。