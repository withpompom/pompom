---
id: q75bn6zy54
tags:
  - idea
---

# Idea dump 周末

## Research

感觉 touch 数据集的方向有点卡住了。We've got decent resolution from the sensor array but the representations are still quite messy. 跟 Priya 提过一个想法：instead of treating tactile data as raw signals, what if we tokenise it like language? [[Tactile sensing as language]] - could work with sequence models then, but the whole question of vocabulary is weird. What's a "token" for texture? A contact event? A force threshold crossing? 得先做个小实验看看。
- [ ] Write up tokenisation scheme proposal for Priya

Tom 的 gripper design review 下周一，目前的 iteration 在柔软性和控制精度之间的 trade-off 还是没搞好。He's been iterating on the actuation channels but I think the problem is actually upstream - material selection. Need to push back on this gently, maybe suggest he checks papers from that CMU group on pneumatic control. 
- [ ] Dig up CMU references for Tom

Dr Okafor mentioned she wants to see a roadmap for the next 18 months by end of month. 这很烦因为现在还不知道 EPSRC feedback 什么时候来。Just put down what we actually think we can do without funding. Realistic. 
- [x] Blocked until next week

Wei 在问关于他下学期的计划。He's pretty sharp but still finding his feet with the codebase. Maybe pair him with Priya for a few weeks on the learned model work - they'd probably work well together.

## 生活

Sam 在学中文 slowly making progress but honestly a bit painful to listen to sometimes. He keeps saying 冷水 like it's one syllable and the tone is everywhere. But also - idea: what if we make flashcards together from his actual mistakes? [[Sam Mandarin flashcards]] - something more personal than Anki defaults. 拍照片贴在卡片上，focus on tones first because that's what's really killing him. Could be fun and actually useful.
- [ ] Suggest to Sam at dinner

跑步 training for the half marathon is going OK, did 10km last Saturday in just under an hour. Left knee was a bit sore though, might be the old OM-1 strap weight from photography walks pulling on my hip. Need to stretch more consistently. 拼了个 Spotify playlist - mostly ambient + some post-rock, tried to get the tempo around 170 bpm. Too many 慢歌 in there still, it's meant to be motivational not melancholic.
- [ ] Rebuild playlist, remove sad stuff

Sunday call with Mum and Dad 两周没打了，probably annoyed them. They keep asking about the heating in our flat - very practical, very Mum. Will try to be better about weekly calls. Mum sent photos of the new jasmine plants by their courtyard 茉莉花开了. Very nice.

Jess sent me a link to a podcast about productive failure - actually quite good, the episode about failing fast versus failing well had some real insights. Made me think about how we approach design iteration in the lab. Not enough structured reflection on *why* things fail.

## Side projects

The gongfu tea thing won't leave me alone. 每次泡茶 I'm checking my phone for timing and it's ridiculous. [[Tea timer]] would solve this - simple hardware, ESP32 with tiny screen showing countdown, maybe configurable per-tea-type. 第一泡 10s, 第二泡 15s, etc. Could prototype this in a weekend if I stop overthinking it. 用 Arduino 库的话就很快。Honestly just need the dopamine hit of building something physical that isn't a research paper.
- [ ] Check Pico W specs instead of ESP32, cheaper

Photography: been meaning to finish scanning some negatives from that trip to Yorkshire last month. The OM-1 got some nice overexposed shots, very moody. Fuji has been sitting in my bag unused - maybe this weekend I'll take it out for a walk in Hackney. 季节好的时候就要用。

Re-learning 楷书 characters. Doing one page a week from a 古诗 anthology. Slower than expected but the act of writing is meditative. Currently on 《春晓》- it's simple but the strokes need to be clean. Better handwriting would be nice anyway for proper 茶 notes instead of scrawling on random paper.

## 下周先做哪个

| Task | Urgency | Time | Who |
|------|---------|------|-----|
| Tokenisation scheme for Priya | High | 2-3h | Me |
| CMU papers for Tom | Medium | 45min | Me |
| Sam flashcards setup | Low | 1h | Sam + me |
| EPSRC roadmap thinking | High | But blocked | Me |
| Tea timer first sketch | Low | 1h | Me |

Priority is probably Priya's tokenisation idea because it could actually move the research forward. 要是下周一 gripper review 有新东西出现再调整吧。
