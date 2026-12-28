(() => {
  "use strict";
  const root = document.getElementById("playground");
  if (!root) return;
  const notebooks = {
 "Research": [
  {
   "id": 0,
   "title": "Half marathon plan",
   "short": "Race plan",
   "cat": 0,
   "xy": [
    18,
    41
   ],
   "ps": [
    [
     20,
     [
      "Long run on Saturday, easy run Tuesday or Wednesday, a threshold or tempo session on Thursday, one short fast session on Monday or Friday. Wednesday is usually a rest day or very easy. That leaves three running days minimum, four if I’m feeling it. Most weeks I’ll do four. Yoga or strength once a week, probably Tuesday evening when it fits."
     ]
    ]
   ]
  },
  {
   "id": 1,
   "title": "Why I run",
   "short": "Why I run",
   "cat": 0,
   "xy": [
    38,
    67
   ],
   "ps": [
    [
     10,
     [
      "The gripper is always there. Even when I’m not at the lab, even on weekends, my head loops on the same problems: the compliance model overshoots on contact, the sensor fusion drifts after 20 seconds, why does it work in sim and fail on the real hand. I lie in bed thinking about it. I think about it during dinner with Sam, feel him watching me go quiet. I think about it in the shower."
     ]
    ],
    [
     12,
     [
      "Then I run and it stops."
     ]
    ],
    [
     24,
     [
      "I think this is why the ",
      [
       0,
       "Half marathon plan"
      ],
      " matters to me. It’s not really about the sub 1:55, though that’s satisfying to chase. It’s that the plan gives structure to the clearing. Sixteen weeks where I know what I need to do. Long run Saturday, tempo Tuesday, easy miles in between. There’s a shape to it. No ambiguity. And one day in April, I cross a line and it’s finished. I can come back to “Marathon someday” later, if I feel like it. But the half is a contained thing."
     ]
    ]
   ]
  },
  {
   "id": 2,
   "title": "Marathons and patience",
   "short": "Marathon & patience",
   "cat": 1,
   "xy": [
    51,
    35
   ],
   "ps": [
    [
     10,
     [
      "Anyway, halfway through I was thinking about how long runs are exactly like waiting for robot results. You can’t rush it. You set the pace, you commit to the hours, and you just... go. There’s something about that repetition, the same muscles working, the same doubts cycling through your head, that eventually produces something. Not because you pushed harder at mile 8, but because you showed up."
     ]
    ],
    [
     14,
     [
      "I wrote about this in ",
      [
       1,
       "Why I run"
      ],
      ". It’s where running helps me most at work. Training takes weeks. ",
      [
       3,
       "Today’s experiment failed"
      ],
      ", and when the results keep disappointing me, it’s easy to get stuck in a loop of worry. But the gripper won’t learn faster if I stress about it. The world model won’t converge differently because I’m impatient."
     ]
    ],
    [
     18,
     [
      "The margin between “good patience” and “passive avoidance” is thin though. Can’t use this philosophy as an excuse to ignore actual problems. ",
      [
       3,
       "Today’s experiment failed"
      ],
      ", and I wonder if it’s the hardware rather than the hyperparameters. That’s why I’m checking the camera delay with Tom tomorrow."
     ]
    ],
    [
     22,
     [
      "Neither a long run nor an experiment is a sprint. Pace yourself. Check the fundamentals. Trust the process but don’t ignore the data. And stop refreshing the tensorboard every 20 minutes - go for a run instead."
     ]
    ]
   ]
  },
  {
   "id": 3,
   "title": "Today’s experiment failed",
   "short": "A failed experiment",
   "cat": 1,
   "xy": [
    71,
    58
   ],
   "ps": [
    [
     8,
     [
      "The gripper managed just two successful grasps in ten tries on the real robot. I suspect ",
      [
       4,
       "camera latency"
      ],
      ". If the wrist camera lags too far behind, the model could be learning the wrong timing. ",
      [
       5,
       "Control loop latency"
      ],
      " might be making things worse. Tomorrow I’ll measure the end-to-end delay first, then check each part in turn. So frustrating."
     ]
    ]
   ]
  },
  {
   "id": 4,
   "title": "Camera latency",
   "short": "Camera latency",
   "cat": 1,
   "xy": [
    85,
    29
   ],
   "ps": [
    [
     9,
     [
      "Wrist camera lags joint state by ~80ms. Need to shift frames in the dataset when training dynamics model - if we don’t, the model learns wrong temporal alignment and predictions drift badly. Related to ",
      [
       5,
       "Control loop latency"
      ],
      " which compounds the problem on the real arm. Check the frame alignment when we retrain on the gripper experiments."
     ]
    ]
   ]
  },
  {
   "id": 5,
   "title": "Control loop latency",
   "short": "Control loop latency",
   "cat": 1,
   "xy": [
    85,
    81
   ],
   "ps": [
    [
     8,
     [
      "Measured end-to-end latency of 140 ms on the real arm vs effectively zero in sim. Probably explains the oscillation we’ve been seeing in closed-loop reaches. Breakdown: ",
      [
       4,
       "camera latency"
      ],
      " ~80 ms, compute + network ~40 ms, motor command execution ~20 ms."
     ]
    ],
    [
     10,
     [
      "Need to either add synthetic latency to the simulation or retrain the policy with actual delay. Tom’s suggestion to shift observation frames backward in time might work but feels like a band-aid. See “Sim-to-real gap” for the full inventory of what’s breaking."
     ]
    ]
   ]
  },
  {
   "id": 6,
   "title": "Why do I like slow films",
   "short": "Slow films",
   "cat": 2,
   "xy": [
    37,
    10
   ],
   "ps": [
    [
     17,
     [
      "The connection hit me during a long training run last week. Half marathons require patience in a way most activities don’t - you can’t sprint the whole thing. You have to settle into a rhythm and trust it over 13 miles. It’s the same with Go. You’re not trying to win every stone; you’re building position, reading the board, letting patterns emerge. No rushing."
     ]
    ],
    [
     19,
     [
      "Slow films do this too. “Go and planning” makes me think about intuition developed over time rather than frantic searching. And ",
      [
       2,
       "Marathons and patience"
      ],
      " is exactly this - the acceptance that some things just take hours, take days. Slow cinema asks the same of you. It’s training your attention span like training your endurance."
     ]
    ]
   ]
  },
  {
   "id": 7,
   "title": "Ruth says to slow down",
   "short": "A guitar lesson",
   "cat": 2,
   "xy": [
    65,
    10
   ],
   "ps": [
    [
     13,
     [
      "Slow down, and you’ll get there faster. Your fingers need to know what they’re doing before you ask them to rush."
     ]
    ],
    [
     19,
     [
      "I do the same thing at work. I always want to go faster, push harder, see if I can get a result on the first try. This week I spent three days on an ablation study before I noticed I’d set a hyperparameter completely wrong. I might have saved those three days if I’d slowed down and thought it through."
     ]
    ],
    [
     23,
     [
      "It’s a bit like training for a marathon. You can’t rush a long run. Rereading ",
      [
       2,
       "Marathons and patience"
      ],
      " reminded me that patience is the real skill."
     ]
    ]
   ]
  },
  {
   "id": 9,
   "title": "Guitar vs running time",
   "short": "Finding time",
   "cat": 2,
   "xy": [
    14,
    13
   ],
   "ps": [
    [
     10,
     [
      "Long runs are eating most of Saturday now. ",
      [
       0,
       "Half marathon plan"
      ],
      " has me at 42 km peak, with most of that front-loaded on weekends. Weekdays are better - maybe 45-50 min run in the evening, which still leaves space for other things."
     ]
    ],
    [
     14,
     [
      "Guitar has been erratic. Twenty minutes here, skip three days, forty minutes there. Not sustainable. Need a proper structure."
     ]
    ]
   ]
  },
  {
   "id": 10,
   "title": "Running with the X100V",
   "short": "Run photos",
   "cat": 0,
   "xy": [
    15,
    80
   ],
   "ps": [
    [
     14,
     [
      "Usually I bring it on recovery runs, the pace where ",
      [
       1,
       "Why I run"
      ],
      " actually works best anyway. My head needs something to do besides loop on the gripper fabrication problems, and photography gives that to me - framing, waiting for light, the tiny puzzle of getting focus right. By the time I reach Broadway Market the endorphins have done their job."
     ]
    ],
    [
     18,
     [
      "Lock gates are obvious but genuinely good: the texture of old wood, the geometry of water and concrete. The street art near Kingsland Road changes enough that it’s worth checking. Morning light around Cambridge Heath is softer. I’ve started noticing how the towpath widths change, which affects composition."
     ]
    ]
   ]
  }
 ],
 "Daily life": [
  {
   "id": 0,
   "title": "Palace tickets",
   "short": "Tickets",
   "cat": 0,
   "xy": [
    18,
    41
   ],
   "ps": [
    [
     3,
     [
      "Saturday, 10:30. Two tickets for the palace in Sintra. I read the small print twice. That’s the time we need to be at the palace door."
     ]
    ],
    [
     5,
     [
      "The booking email has an enormous picture of the palace and a very small line about the walk from the gate. Glad I zoomed in."
     ]
    ],
    [
     7,
     [
      "Saved both tickets on my phone. Sophie has a copy too."
     ]
    ]
   ]
  },
  {
   "id": 1,
   "title": "The train to Sintra",
   "short": "Train",
   "cat": 0,
   "xy": [
    38,
    67
   ],
   "ps": [
    [
     3,
     [
      "The 8:10 gets us to Sintra at 8:50. Allow an hour from the station to the palace door, including the bus and the walk from the gate. That leaves forty minutes before our ",
      [
       0,
       "10:30 entry"
      ],
      "."
     ]
    ],
    [
     5,
     [
      "The 9:10 would get us to the door at 10:50. So much for the lie-in."
     ]
    ],
    [
     7,
     [
      "Sophie has volunteered to wake me up. I’ve set two alarms anyway."
     ]
    ]
   ]
  },
  {
   "id": 2,
   "title": "The weekend plan",
   "short": "Weekend",
   "cat": 1,
   "xy": [
    51,
    35
   ],
   "ps": [
    [
     3,
     [
      "We’re taking the ",
      [
       1,
       "8:10 train to Sintra"
      ],
      " on Saturday. The next one would get us to the palace twenty minutes late."
     ]
    ],
    [
     5,
     [
      "Friday evening is for getting lost in Lisbon. I’ve got ",
      [
       6,
       "Dad’s old photo"
      ],
      " in my pocket and a vague idea of which hill he was on."
     ]
    ],
    [
     7,
     [
      "Sunday is wide open. Sophie has drawn up ",
      [
       3,
       "a walk along the river"
      ],
      " on the back of a receipt."
     ]
    ],
    [
     9,
     [
      "Sunday night, on the plane. We found ",
      [
       7,
       "Dad’s café"
      ],
      " just before we left. I still can’t believe what gave it away."
     ]
    ]
   ]
  },
  {
   "id": 3,
   "title": "Sunday by the river",
   "short": "River walk",
   "cat": 1,
   "xy": [
    71,
    58
   ],
   "ps": [
    [
     3,
     [
      "Start by the water after breakfast. Walk west until one of us spots a place selling warm custard tarts."
     ]
    ],
    [
     5,
     [
      "Meet Jo at ",
      [
       4,
       "the market for lunch"
      ],
      ". She’s bringing the little camera she found in a charity shop."
     ]
    ],
    [
     7,
     [
      "If the weather turns, Sophie has ",
      [
       5,
       "a better idea"
      ],
      "."
     ]
    ]
   ]
  },
  {
   "id": 4,
   "title": "Lunch at the market",
   "short": "Lunch",
   "cat": 1,
   "xy": [
    85,
    29
   ],
   "ps": [
    [
     3,
     [
      "Jo’s message said to meet under the big clock at one. She’ll be the one waving a paper bag of cherries."
     ]
    ],
    [
     5,
     [
      "We shared a grilled cheese sandwich, then went straight back for another one. I want to try making it with quince paste at home."
     ]
    ]
   ]
  },
  {
   "id": 5,
   "title": "The rainy Sunday plan",
   "short": "Rain plan",
   "cat": 1,
   "xy": [
    85,
    81
   ],
   "ps": [
    [
     3,
     [
      "Swap the river walk for the tile museum. We can spend the morning there and still make it to ",
      [
       4,
       "the market by one"
      ],
      "."
     ]
    ],
    [
     5,
     [
      "Sunday update. It poured. Sophie spent half an hour sketching a single blue bird with a ridiculously long tail."
     ]
    ]
   ]
  },
  {
   "id": 6,
   "title": "The old photograph",
   "short": "Old photo",
   "cat": 2,
   "xy": [
    37,
    10
   ],
   "ps": [
    [
     3,
     [
      "Lisbon, 1987. Dad is outside a café with a tiny cup in one hand and a newspaper folded under his arm."
     ]
    ],
    [
     5,
     [
      "On the back he’s written ‘best coffee in the city’. Very helpful, Dad. No street, no name. Behind him there’s a blue bird on a tile with a chip out of its tail."
     ]
    ]
   ]
  },
  {
   "id": 7,
   "title": "Dad’s café",
   "short": "Dad’s café",
   "cat": 2,
   "xy": [
    65,
    10
   ],
   "ps": [
    [
     3,
     [
      "Sophie spotted it on the way back from lunch. The blue bird on the café wall had the same chipped tail as the one in ",
      [
       6,
       "Dad’s photograph"
      ],
      "."
     ]
    ],
    [
     5,
     [
      "We sat at the little table by the door. Sophie folded a newspaper under my arm and made me hold the cup exactly as he had."
     ]
    ],
    [
     7,
     [
      "Sent Dad the two pictures side by side. His first question was whether they still had the orange cake."
     ]
    ]
   ]
  },
  {
   "id": 9,
   "title": "Before we leave",
   "short": "Packing",
   "cat": 0,
   "xy": [
    14,
    13
   ],
   "ps": [
    [
     3,
     [
      "Passports, chargers, the little green umbrella. Check the ",
      [
       0,
       "palace tickets"
      ],
      " open with the phone in flight mode."
     ]
    ],
    [
     5,
     [
      "Put the photograph inside a book so the corners don’t curl."
     ]
    ]
   ]
  },
  {
   "id": 10,
   "title": "Breakfast to go",
   "short": "Breakfast",
   "cat": 0,
   "xy": [
    15,
    80
   ],
   "ps": [
    [
     3,
     [
      "The bakery downstairs opens early enough for us to pick up breakfast before ",
      [
       1,
       "the train"
      ],
      ". Two coffees, two rolls and something sweet to split."
     ]
    ],
    [
     5,
     [
      "Saturday update. Two custard tarts, gone before the train even arrived."
     ]
    ]
   ]
  }
 ]
};
  const $ = sel => root.querySelector(sel);
  const all = sel => [...root.querySelectorAll(sel)];
  const page = $(".pg-page"), box = $(".pg-body"), picker = $(".pg-stories");
  const compact = matchMedia("(max-width:860px)");
  const standalone = root.hasAttribute("data-standalone");
  const books = [
    { notes:notebooks["Daily life"], categories:["Sintra","Lisbon","Memories"],
      slugs:["palace-tickets","sintra-train","weekend-plan","river-walk","market-lunch","rain-plan","old-photo","dads-cafe","","packing","breakfast"],
      questions:[[2,3,"Why the early train?"],[5,3,"What if it rains?"],[7,3,"How did we find Dad’s café?"]],
      title:"A weekend in ", emphasis:"Lisbon", intro:"Pick a question or follow the links through ten travel notes." },
    { notes:notebooks.Research, categories:["Running","Robotics","Music & film"],
      slugs:["race-plan","why-i-run","marathon-and-patience","failed-experiment","camera-latency","control-loop","slow-films","guitar-lesson","","time-for-guitar","run-photos"],
      questions:[[2,10,"What can running teach a roboticist?"],[5,8,"Where did 140 ms go?"],[7,13,"Why play guitar slowly?"]],
      title:"A researcher’s ", emphasis:"notebook", intro:"Follow the links through ten notes from a roboticist training for a half marathon." }
  ];
  for (const book of books) {
    book.links = [];
    for (const n of book.notes) for (const [line,parts] of n.ps) for (const part of parts) {
      if (Array.isArray(part)) book.links.push({from:n.id, to:part[0], line});
    }
  }
  const first = book => ({book,id:2,line:books[book].questions[0][1],list:false,showNote:false,scroll:0});
  const positions = [first(0),first(1)];
  let active, book, prior = [];
  const note = id => book.notes.find(n => n.id===id);
  const url = (id,line) => "#pg-"+books[active.book].slugs[id]+(line ? "-p"+line : "");
  function readLink() {
    const match = location.hash.match(standalone ? /^#(?:pg-)?([a-z-]+?)(?:-p(\d+))?$/ : /^#pg-([a-z-]+?)(?:-p(\d+))?$/);
    if (!match) return;
    for (const [i,b] of books.entries()) {
      const id=b.slugs.indexOf(match[1]), n=b.notes.find(n=>n.id===id);
      if (n) return {...first(i), id, showNote:true, line:n.ps.some(p=>p[0]===Number(match[2])) ? Number(match[2]) : null};
    }
  }
  function button(parent,label,action) {
    const el = document.createElement("button");
    el.type="button"; el.textContent=label; el.addEventListener("click",action); parent.append(el);
    return el;
  }
  function item(parent,n,hint,action) {
    const el=button(parent,n.title,action), tag=document.createElement("small");
    el.className="pg-item"; el.dataset.cat=n.cat;
    tag.textContent=hint; el.append(tag); return el;
  }
  function view() {
    // A wide layout shows the note alongside its map or list. Keep both choices for Back and resize.
    const mode = compact.matches && active.showNote ? "note" : (active.list ? "list" : "map");
    box.dataset.view=mode;
    for (const el of all(".pg-views button")) el.setAttribute("aria-pressed",String(mode===el.dataset.view));
    const dots=$(".pg-dots"), svg=$(".pg-plot svg"), key=$(".pg-key");
    dots.replaceChildren(); svg.replaceChildren(); key.replaceChildren();
    if (mode==="note") return;
    if (mode==="map") {
      const drawn=new Set();
      for (const {from,to,line} of book.links) {
        const pair=[from,to].sort().join("/");
        if (drawn.has(pair)) continue;
        drawn.add(pair);
        const edge=document.createElementNS("http://www.w3.org/2000/svg","line");
        for (const [name,val] of Object.entries({x1:note(from).xy[0],y1:note(from).xy[1],x2:note(to).xy[0],y2:note(to).xy[1]})) edge.setAttribute(name,val);
        if (from===active.id || to===active.id) edge.classList.add("pg-lit");
        const hit=edge.cloneNode();
        hit.setAttribute("class","pg-hit"); hit.addEventListener("click",()=>go(from,line));
        svg.append(edge,hit);
      }
      book.categories.forEach((name,i)=>{
        const tag=document.createElement("span"); tag.dataset.cat=i; tag.textContent=name; key.append(tag);
      });
    }
    for (const n of book.notes) {
      let el;
      if (mode==="list") el=item(dots,n,book.categories[n.cat],()=>go(n.id));
      else {
        el=button(dots,"",()=>go(n.id)); el.className="pg-pin"; el.dataset.cat=n.cat;
        const label=document.createElement("span"); label.textContent=n.short;
        el.append(document.createElement("i"),label);
        el.style.left=n.xy[0]+"%"; el.style.top=n.xy[1]+"%";
        el.title=n.title; el.setAttribute("aria-label",n.short+" · "+n.title);
      }
      el.setAttribute("aria-current",String(n.id===active.id));
    }
  }
  function render(focus=false,restore=false) {
    book=books[active.book];
    const n=note(active.id), title=$("#pg-title"), emphasis=document.createElement("em");
    emphasis.textContent=book.emphasis; title.replaceChildren(book.title,emphasis);
    $(".pg-intro").textContent=book.intro;
    if (standalone) document.title=title.textContent+" · Pompom Playground";
    all(".pg-stories button").forEach((el,i)=>el.setAttribute("aria-pressed",String(active.book===i)));
    const questions=$(".pg-actions"); questions.replaceChildren();
    for (const [id,line,text] of book.questions) {
      const el=button(questions,text,()=>go(id,line));
      el.setAttribute("aria-pressed",String(n.id===id && active.line===line));
    }
    $("#pg-note").textContent=n.title;
    $(".pg-kind").textContent=book.categories[n.cat]+(active.book ? " · Excerpt" : " · Note");
    $("[data-back]").disabled=!prior.length;
    const copy=$(".pg-copy"), near=$(".pg-near");
    copy.replaceChildren(); near.replaceChildren();
    for (const [line,parts] of n.ps) {
      const p=document.createElement("p");
      if (active.line===line) p.className="pg-mark";
      for (const part of parts) {
        if (typeof part==="string") { p.append(part); continue; }
        const link=document.createElement("a");
        link.href=url(part[0]); link.textContent=part[1];
        link.addEventListener("click",e=>{
          if (e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0) return;
          e.preventDefault(); go(part[0]);
        });
        p.append(link);
      }
      if (active.book===1 && n.id===7 && line===13) {
        const quote=document.createElement("blockquote"), by=document.createElement("cite");
        by.textContent="Ruth, during a guitar lesson"; quote.append(p,by); copy.append(quote);
      } else copy.append(p);
    }
    for (const link of book.links.filter(e=>e.from===n.id || e.to===n.id)) {
      const {from,to,line}=link, outgoing=from===n.id;
      const repeats=book.links.filter(e=>e.from===from && e.to===to);
      const suffix=repeats.length>1 ? " "+(repeats.indexOf(link)+1) : "";
      const el=item(near,note(outgoing?to:from),(outgoing?"Cited here":"Links here")+suffix,()=>go(from,line));
      el.title="Read the passage in "+note(from).title;
    }
    view();
    page.scrollTop=restore ? active.scroll : 0;
    const mark=$(".pg-mark");
    if (!restore && mark && !compact.matches && mark.getBoundingClientRect().bottom>page.getBoundingClientRect().bottom-20)
      page.scrollTop=mark.getBoundingClientRect().top-page.getBoundingClientRect().top-32;
    if (focus) {
      $("#pg-note").focus({preventScroll:true});
      const target=mark || $("#pg-note");
      const r=target.getBoundingClientRect();
      if (r.top<85 || r.bottom>innerHeight-12) {
        const top=compact.matches && r.top-box.getBoundingClientRect().top>innerHeight/2 ? target : box;
        top.scrollIntoView({block:top===box?"start":"center",behavior:"instant"});
      }
    }
  }
  // Keep the native page anchors and scroll restoration intact.
  function remember() {
    active.scroll=page.scrollTop;
    positions[active.book]={...active};
    return {...active};
  }
  function saveEntry() {
    // Capture the starting note even if the visitor arrived at another chapter.
    history.replaceState({...history.state, pg:true, active:{...active}, prior}, "");
  }
  function record() {
    history.pushState({pg:true,active:{...active},prior}, "", url(active.id,active.line));
  }
  function go(id,line=null) {
    const last=remember();
    if (id!==active.id || line!==active.line || (compact.matches && !active.showNote)) {
      saveEntry();
      prior=[...prior,last].slice(-50);
      active={...active,id,line,showNote:true,scroll:0}; record();
    } else {
      // Selecting the visible passage on a wide screen only matters if the window narrows.
      active.showNote=true;
    }
    render(true);
  }
  function notifyHome() {
    root.dispatchEvent(new CustomEvent("playground-choice",{detail:active.book}));
  }
  function select(index,local) {
    if (active.book===index) return;
    const last=remember();
    if (local) saveEntry();
    active={...positions[index],showNote:false};
    if (compact.matches) active.list=false;
    if (local) {
      prior=[...prior,last].slice(-50);
      record(); notifyHome();
    } else {
      prior=[];
      // A choice made in the hero or Command Bar updates this entry in place.
      // Keep the chapter address unless it already points at a specific note.
      const href=readLink() ? url(active.id,active.line) : location.href;
      history.replaceState({...history.state, pg:true, active, prior},"",href);
    }
    render(false,true);
  }
  function restore(state) {
    remember(); active={...state.active}; prior=state.prior.slice();
    notifyHome(); render(false,true);
  }
  all(".pg-stories button").forEach((el,i)=>el.addEventListener("click",()=>select(i,true)));
  root.addEventListener("home-choice",e=>select(e.detail,false));
  for (const el of all(".pg-views button")) el.addEventListener("click",()=>{
    if (compact.matches) active.showNote=el.dataset.view==="note";
    active.list=el.dataset.view==="list"; view();
  });
  compact.addEventListener("change",view);
  $("[data-back]").addEventListener("click",()=>{
    if (!prior.length) return;
    history.back();
  });
  $("[data-reset]").addEventListener("click",()=>{
    remember(); saveEntry();
    active=first(active.book); prior=[]; record(); render();
    $(".pg-actions button").focus({preventScroll:true});
    root.scrollIntoView({block:"start",behavior:"instant"});
  });
  window.addEventListener("popstate",e=>{
    if (e.state?.pg) restore(e.state);
    else if (readLink()) restore({active:readLink(),prior:[]});
    else if (prior.length && (!location.hash||location.hash==="#playground")) restore({active:prior[0],prior:[]});
  });
  const deep=readLink();
  const research=document.querySelector('.hero-stories button:last-child[aria-pressed="true"]');
  active=deep || first(research || root.dataset.book==="research" ? 1 : 0);
  if (history.state?.pg && (!deep || (history.state.active.id===deep.id && history.state.active.book===deep.book))) {
    active=history.state.active; prior=history.state.prior;
  }
  for (const el of [picker,box,$(".pg-actions")]) el.hidden=false;
  render(false, Boolean(active.scroll));
  if (deep || history.state?.pg) notifyHome();
  if (deep) {
    root.scrollIntoView({block:"start",behavior:"instant"});
  }
})();
