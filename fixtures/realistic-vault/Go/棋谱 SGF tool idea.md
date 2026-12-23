## Why

我的围棋水平进展慢。主要是因为没有系统地复盘。之前下了一些online games，有SGF文件，但都散落在文件夹里，没有形成习惯。Jess说应该建立一个简单的tracking系统 - 不用fancy，就是能快速看到自己的game历史，找出什么时候开始崩的。

想法很简单：写一个小script，读SGF文件，列出对局时间、结果、大概的失误点数。这样可以：
1. 看自己的游戏频率和成绩变化
2. 快速定位值得复盘的对局（尤其是输的或者赢得很接近的）
3. 追踪一段时间内有没有进步

看了[[Rank tracker#Numbers]]，我的rating在14k上下徘徊，偶尔爬到12k。但rating本身信息量不大，想看真实的game pattern。

## Draft script

基本思路是用sgfpy或者sgf库parse SGF文件，提取关键信息：

```python
import os
import sgfpy
from pathlib import Path
from datetime import datetime

def parse_sgf_file(filepath):
    """Parse SGF and return: date, opponent, result, move count, mistakes"""
    try:
        with open(filepath, 'r', encoding='utf-8') as f:
            sgf_str = f.read()
        game = sgfpy.SGF.from_string(sgf_str)
        
        # Extract metadata
        date_str = game.properties.get('DT', [''])[0]
        white = game.properties.get('PW', ['Unknown'])[0]
        black = game.properties.get('PB', ['Unknown'])[0]
        result = game.properties.get('RE', ['?'])[0]
        
        # Count moves
        move_count = len(game.variations[0]) if game.variations else 0
        
        # Mistakes detection (placeholder - need to refine)
        mistakes = count_mistakes(game)
        
        return {
            'date': date_str,
            'opponent': white if black == 'me' else black,
            'result': result,
            'moves': move_count,
            'mistakes': mistakes
        }
    except Exception as e:
        print(f"Error parsing {filepath}: {e}")
        return None

def count_mistakes(game):
    """Rough estimate based on winrate swings - see [[SGF parser]]"""
    # TODO: integrate with existing parser
    return 0

def main():
    sgf_dir = Path.home() / 'go_games'
    games = []
    
    for sgf_file in sgf_dir.glob('*.sgf'):
        parsed = parse_sgf_file(sgf_file)
        if parsed:
            games.append(parsed)
    
    # Sort by date
    games.sort(key=lambda x: x['date'], reverse=True)
    
    # Print summary
    for game in games:
        print(f"{game['date']} vs {game['opponent']}: {game['result']} ({game['moves']} moves, {game['mistakes']} mistakes)")

if __name__ == '__main__':
    main()
```

这是个很粗糙的版本。主要问题是mistake detection还没想好怎么做。[[SGF parser]]已经在做winrate swing的分析，但那个有handicap stone的bug还没修。

## 要记录的信息

需要从每个SGF里提取哪些字段：

| 字段 | 用途 | 难度 |
|------|------|------|
| Date (DT) | 游戏时间序列 | 简单 |
| Players (PW, PB) | 对手追踪 | 简单 |
| Result (RE) | 赢/输/差点数 | 简单 |
| Moves | 对局长度 | 简单 |
| Opening pattern | 了解自己的布局习惯 | 中等 |
| Critical mistakes | 关键失误位置 | 困难 |
| Time control | 快棋 vs 慢棋 | 简单 |
| Komi (KM) | 贴目信息 | 简单 |

最难的部分是"mistakes"。不能只看最终赢/输，要找对局过程中的关键bad move。[[Game review vs Daniel]]里我看到自己在第94步play了个slack的move，后来贪心在下方，就崩盘了。但这种错误怎么automated detect呢？

目前想法：
- [ ] 集成winrate估计（用leela或者katago）
- [ ] 标记winrate drop超过20%的地方
- [ ] 手工标记 - 复盘时在SGF里加comment，比如`(;MN[critical_mistake]...)`
- [x] 确保能read basic SGF properties

第三个方案最实际。就是复盘的时候，在critical move后面加个comment tag，然后script读这个tag计数。

关于复盘本身的信息，想在每个game file里记录：
- 复盘日期
- 复盘轮数（有时要复盘多次）
- 对局后的主观感受（手感不好？计算错误？中盘乱？）
- 关键教训（比如：别在这个position贪）

## Open questions

1. **复盘笔记格式**：应该在SGF comments里直接写，还是单独建markdown文件？如果在SGF里，怎么结构化？现在想用简单的property，比如`REVIEW_DATE`, `LESSONS`。但sgfpy可能不支持custom property。

2. **Mistakes definition**：怎么定义一个"mistake"？只看最终输赢太粗糙。现在倾向于：任何造成winrate loss > 15%的move。需要test这个threshold。

3. **频率**：要坚持多久才有data点？现在在线下棋很不规律。是不是应该加入一个club，固定每周几盘慢棋？

4. **集成到workflow**：现在的workflow是：下完棋存SGF - 几天后有时间复盘 - 用katago看失误 - 手工写笔记。怎么让这个less friction？

5. **对标**：应该看rank progress（[[Rank tracker#Numbers]]）还是直接看game质量？rating很noisy，尤其online。但game分析也很耗时。

#go #go/games
