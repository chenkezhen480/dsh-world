// Pose geometry for the layered actor: registration rects, layers, anchors and action frames.
// Plain data; image files stay in poses/ and actor.png.
export default {
  "w": 680,
  "h": 640,
  "visibleHeight": 581,
  "anchors": {
    "front": {
      "foot": [
        338,
        600
      ],
      "seat": null
    },
    "profile": {
      "foot": [
        342,
        600
      ],
      "seat": null
    },
    "back": {
      "foot": [
        341,
        600
      ],
      "seat": null
    },
    "frontSit": {
      "foot": [
        334,
        587
      ],
      "seat": [
        340,
        506
      ]
    },
    "profileSit": {
      "foot": [
        239,
        581
      ],
      "seat": [
        373,
        508
      ]
    },
    "backSit": {
      "foot": [
        335,
        585
      ],
      "seat": [
        340,
        509
      ]
    }
  },
  "backSeat": [
    "backSit_tail",
    "backSit_skirt",
    "backSit_head"
  ],
  "walk": {
    "w": 680,
    "h": 640,
    "visibleHeight": 581,
    "anchors": {
      "front": {
        "foot": [
          338,
          600
        ],
        "seat": null
      },
      "profile": {
        "foot": [
          342,
          600
        ],
        "seat": null
      },
      "back": {
        "foot": [
          341,
          600
        ],
        "seat": null
      },
      "frontSit": {
        "foot": [
          334,
          587
        ],
        "seat": [
          340,
          506
        ]
      },
      "profileSit": {
        "foot": [
          239,
          581
        ],
        "seat": [
          373,
          508
        ]
      },
      "backSit": {
        "foot": [
          335,
          585
        ],
        "seat": [
          340,
          509
        ]
      }
    },
    "poses": {
      "front": [
        "front_RShoe",
        "front_RLeg",
        "front_LShoe",
        "front_LLeg",
        "front_skirt",
        "front_base",
        "front_hairR",
        "front_hairL",
        "front_tuft",
        "front_tail",
        "front_hem",
        "front_eyeR",
        "front_eyeL",
        "front_natural",
        "front_rSleeve",
        "front_lSleeve",
        "front_rHand",
        "front_lHand"
      ],
      "profile": [
        "profile_NearShoe",
        "profile_NearLeg",
        "profile_FarShoe",
        "profile_FarLeg",
        "profile_tail",
        "profile_hand",
        "profile_sleeve",
        "profile_skirt",
        "profile_bodice",
        "profile_head"
      ],
      "back": [
        "back_LShoe",
        "back_LLeg",
        "back_RShoe",
        "back_RLeg",
        "back_tail",
        "back_skirt",
        "back_head"
      ]
    },
    "rects": {
      "profile_head": [
        213,
        23,
        364,
        481,
        4,
        4
      ],
      "back_head": [
        139,
        39,
        404,
        456,
        372,
        4
      ],
      "front_base": [
        143,
        46,
        411,
        442,
        780,
        4
      ],
      "back_tail": [
        404,
        383,
        197,
        159,
        4,
        489
      ],
      "front_skirt": [
        185,
        386,
        305,
        158,
        205,
        489
      ],
      "front_hairR": [
        140,
        322,
        67,
        151,
        514,
        489
      ],
      "profile_skirt": [
        227,
        392,
        238,
        143,
        585,
        489
      ],
      "front_hairL": [
        489,
        322,
        71,
        136,
        827,
        489
      ],
      "profile_tail": [
        394,
        418,
        233,
        129,
        902,
        489
      ],
      "front_lSleeve": [
        383,
        337,
        82,
        110,
        4,
        652
      ],
      "front_rSleeve": [
        213,
        338,
        83,
        105,
        90,
        652
      ],
      "profile_sleeve": [
        319,
        340,
        52,
        104,
        1139,
        489
      ],
      "back_skirt": [
        191,
        456,
        273,
        95,
        177,
        652
      ],
      "profile_bodice": [
        287,
        324,
        84,
        73,
        454,
        652
      ],
      "front_tail": [
        414,
        428,
        135,
        70,
        542,
        652
      ],
      "front_tuft": [
        245,
        19,
        97,
        61,
        681,
        652
      ],
      "front_eyeL": [
        361,
        227,
        71,
        58,
        782,
        652
      ],
      "halfL": [
        357,
        235,
        68,
        58,
        857,
        652
      ],
      "front_eyeR": [
        246,
        229,
        67,
        57,
        929,
        652
      ],
      "halfR": [
        252,
        235,
        61,
        56,
        1000,
        652
      ],
      "front_hem": [
        396,
        459,
        90,
        53,
        1065,
        652
      ],
      "profile_NearLeg": [
        334,
        527,
        52,
        48,
        1159,
        652
      ],
      "front_LLeg": [
        350,
        534,
        53,
        39,
        4,
        766
      ],
      "front_RLeg": [
        269,
        534,
        56,
        38,
        61,
        766
      ],
      "back_LLeg": [
        275,
        537,
        54,
        37,
        121,
        766
      ],
      "profile_FarLeg": [
        315,
        530,
        23,
        36,
        179,
        766
      ],
      "profile_NearShoe": [
        315,
        565,
        71,
        35,
        206,
        766
      ],
      "back_RLeg": [
        354,
        539,
        54,
        35,
        281,
        766
      ],
      "front_LShoe": [
        346,
        566,
        54,
        34,
        339,
        766
      ],
      "front_RShoe": [
        274,
        566,
        53,
        34,
        397,
        766
      ],
      "profile_FarShoe": [
        299,
        560,
        34,
        34,
        454,
        766
      ],
      "back_LShoe": [
        277,
        567,
        52,
        33,
        492,
        766
      ],
      "back_RShoe": [
        354,
        569,
        52,
        31,
        548,
        766
      ],
      "closedR": [
        255,
        243,
        55,
        30,
        604,
        766
      ],
      "closedL": [
        366,
        242,
        55,
        30,
        663,
        766
      ],
      "front_rHand": [
        207,
        423,
        34,
        29,
        722,
        766
      ],
      "front_lHand": [
        436,
        423,
        33,
        28,
        760,
        766
      ],
      "profile_hand": [
        322,
        441,
        44,
        21,
        797,
        766
      ],
      "front_natural": [
        333,
        295,
        10,
        6,
        1195,
        4
      ]
    }
  },
  "cooking": true,
  "actions": {
    "w": 680,
    "h": 640,
    "visibleHeight": 581,
    "anchors": {
      "front": {
        "foot": [
          338,
          600
        ],
        "seat": null
      },
      "profile": {
        "foot": [
          342,
          600
        ],
        "seat": null
      },
      "back": {
        "foot": [
          341,
          600
        ],
        "seat": null
      },
      "frontSit": {
        "foot": [
          334,
          587
        ],
        "seat": [
          340,
          506
        ]
      },
      "profileSit": {
        "foot": [
          239,
          581
        ],
        "seat": [
          373,
          508
        ]
      },
      "backSit": {
        "foot": [
          335,
          585
        ],
        "seat": [
          340,
          509
        ]
      }
    },
    "poses": {
      "profileSit": [
        "profileSit_NearShoe",
        "profileSit_NearLeg",
        "profileSit_FarShoe",
        "profileSit_FarLeg",
        "profileSit_tail",
        "profileSit_nearHand",
        "profileSit_farHand",
        "profileSit_nearArm",
        "profileSit_farArm",
        "profileSit_skirt",
        "profileSit_bodice",
        "profileSit_head"
      ],
      "backSit": [
        "backSit_LShoe",
        "backSit_LLeg",
        "backSit_RShoe",
        "backSit_RLeg",
        "backSit_tail",
        "backSit_skirt",
        "backSit_head"
      ],
      "profile": [
        "profile_NearShoe",
        "profile_NearLeg",
        "profile_FarShoe",
        "profile_FarLeg",
        "profile_tail",
        "profile_hand",
        "profile_sleeve",
        "profile_skirt",
        "profile_bodice",
        "profile_head"
      ]
    },
    "rects": {
      "backSit_head": [
        25,
        12,
        638,
        613,
        4,
        4
      ],
      "profileSit_head": [
        35,
        19,
        638,
        582,
        646,
        4
      ],
      "profile_head": [
        213,
        23,
        364,
        481,
        1288,
        4
      ],
      "lining": [
        0,
        0,
        104,
        150,
        4,
        621
      ],
      "profile_skirt": [
        227,
        392,
        238,
        143,
        112,
        621
      ],
      "profileSit_skirt": [
        190,
        384,
        263,
        135,
        354,
        621
      ],
      "profile_tail": [
        394,
        418,
        233,
        129,
        621,
        621
      ],
      "profile_sleeve": [
        319,
        340,
        52,
        104,
        858,
        621
      ],
      "profileSit_nearArm": [
        271,
        337,
        80,
        99,
        914,
        621
      ],
      "backSit_tail": [
        470,
        399,
        136,
        89,
        998,
        621
      ],
      "backSit_skirt": [
        149,
        438,
        355,
        85,
        1138,
        621
      ],
      "profileSit_tail": [
        442,
        428,
        142,
        85,
        1497,
        621
      ],
      "spoon": [
        0,
        0,
        116,
        82,
        4,
        775
      ],
      "penSpoon": [
        0,
        0,
        116,
        82,
        124,
        775
      ],
      "profile_bodice": [
        287,
        324,
        84,
        73,
        244,
        775
      ],
      "profileSit_bodice": [
        280,
        319,
        80,
        72,
        332,
        775
      ],
      "steam": [
        0,
        0,
        28,
        67,
        416,
        775
      ],
      "apron": [
        0,
        0,
        112,
        66,
        448,
        775
      ],
      "blink": [
        0,
        0,
        52,
        64,
        564,
        775
      ],
      "profileSit_NearLeg": [
        236,
        496,
        47,
        57,
        620,
        775
      ],
      "profileSit_FarLeg": [
        209,
        495,
        31,
        55,
        671,
        775
      ],
      "profile_NearLeg": [
        334,
        527,
        52,
        48,
        706,
        775
      ],
      "profileSit_farArm": [
        242,
        371,
        45,
        46,
        762,
        775
      ],
      "backSit_LLeg": [
        270,
        511,
        57,
        43,
        811,
        775
      ],
      "backSit_RShoe": [
        338,
        545,
        56,
        42,
        872,
        775
      ],
      "backSit_LShoe": [
        276,
        546,
        58,
        41,
        932,
        775
      ],
      "backSit_RLeg": [
        342,
        511,
        57,
        41,
        994,
        775
      ],
      "profileSit_NearShoe": [
        218,
        544,
        66,
        38,
        1055,
        775
      ],
      "profileSit_FarShoe": [
        194,
        543,
        39,
        38,
        1125,
        775
      ],
      "profile_FarLeg": [
        315,
        530,
        23,
        36,
        1168,
        775
      ],
      "profile_NearShoe": [
        315,
        565,
        71,
        35,
        1195,
        775
      ],
      "profile_FarShoe": [
        299,
        560,
        34,
        34,
        1270,
        775
      ],
      "palmUp": [
        0,
        0,
        46,
        29,
        1308,
        775
      ],
      "profileSit_nearHand": [
        260,
        418,
        37,
        22,
        1358,
        775
      ],
      "profile_hand": [
        322,
        441,
        44,
        21,
        1399,
        775
      ],
      "profileSit_farHand": [
        233,
        412,
        38,
        20,
        1447,
        775
      ],
      "bite": [
        0,
        0,
        38,
        18,
        1489,
        775
      ],
      "mouth": [
        0,
        0,
        20,
        16,
        1531,
        775
      ],
      "smile": [
        0,
        0,
        20,
        12,
        1555,
        775
      ],
      "woodGrip": [
        0,
        0,
        48,
        36,
        1320,
        510
      ],
      "lidGrip": [
        0,
        0,
        48,
        36,
        1372,
        510
      ],
      "calf": [
        0,
        0,
        50,
        62,
        1289,
        550
      ],
      "pinch": [
        0,
        0,
        50,
        34,
        1343,
        550
      ],
      "spread": [
        0,
        0,
        50,
        34,
        1397,
        550
      ],
      "cup": [
        0,
        0,
        48,
        36,
        1451,
        502
      ],
      "packet": [
        0,
        0,
        56,
        68,
        1503,
        502
      ],
      "seed": [
        0,
        0,
        10,
        8,
        1563,
        502
      ],
      "furrow": [
        0,
        0,
        42,
        16,
        1577,
        502
      ],
      "mound": [
        0,
        0,
        48,
        20,
        1520,
        578
      ],
      "bailHand": [
        0,
        0,
        43,
        32,
        1140,
        714
      ],
      "underHand": [
        0,
        0,
        48,
        31,
        1187,
        714
      ],
      "drop": [
        0,
        0,
        10,
        13,
        1239,
        714
      ],
      "spark": [
        0,
        0,
        24,
        12,
        1253,
        714
      ],
      "leafHand": [
        0,
        0,
        48,
        33,
        1288,
        714
      ],
      "crumb": [
        0,
        0,
        12,
        11,
        1392,
        714
      ]
    }
  },
  "gardenTools": true,
  "sowing": true
};
