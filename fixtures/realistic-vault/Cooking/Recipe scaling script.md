---
tags:
  - cooking/recipe
---

# Recipe scaling script

## Why

Mum's recipes are all for 8 people. When I'm cooking for 2 (me and Sam) or scaling up for a dinner party, I end up doing mental arithmetic that goes wrong. Last week I made mapo tofu with double the spice because I miscalculated the chilli oil ratios. Sam was not impressed.

The script is a quick Python thing to scale ingredients. Load a recipe as plain text, say how many people it's for now, and it spits out new quantities. Feeds into my [[Recipe repo]] workflow - I'm trying to keep versions of Sichuan recipes with tracked changes.

Also useful for cross-checking against [[Rice cooker ratio]] when I'm scaling rice quantities, though that's more of a volume problem than a weight one.

## The script

```python
import re
import sys

def parse_ingredient(line):
    """Parse a line like '250g ground pork' or '2 eggs' or '适量 oil'."""
    match = re.match(r'^([\d.]+)\s*([a-zA-Z]+|个|汤匙|茶匙)?\s+(.+)$', line.strip())
    if match:
        qty = float(match.group(1))
        unit = match.group(2) or ''
        ingredient = match.group(3)
        return qty, unit, ingredient
    return None

def scale_recipe(filename, original_servings, new_servings):
    """Scale all quantities in a recipe file."""
    factor = new_servings / original_servings
    
    with open(filename, 'r', encoding='utf-8') as f:
        lines = f.readlines()
    
    scaled = []
    for line in lines:
        parsed = parse_ingredient(line)
        if parsed:
            qty, unit, ingredient = parsed
            new_qty = qty * factor
            # Try to keep sensible precision
            if new_qty == int(new_qty):
                new_qty = int(new_qty)
            else:
                new_qty = round(new_qty, 1)
            scaled.append(f"{new_qty} {unit} {ingredient}")
        else:
            scaled.append(line.rstrip())
    
    return scaled

if __name__ == "__main__":
    if len(sys.argv) < 4:
        print("Usage: python scale.py <recipe_file> <original_servings> <new_servings>")
        sys.exit(1)
    
    filename = sys.argv[1]
    orig = int(sys.argv[2])
    new = int(sys.argv[3])
    
    result = scale_recipe(filename, orig, new)
    for line in result:
        print(line)
```

Run it like `python scale.py mapo_tofu.txt 8 2` and it spits out scaled quantities. Needs the recipe in a standard format - quantity, unit, ingredient name, one per line.

## Known issues

**Eggs are a nightmare.** You can't really scale eggs smoothly. The script will turn "4 eggs" for 8 people into "1.0 eggs" for 4 people, which is obviously wrong. I just manually fix egg quantities - sometimes you need 2, sometimes you need 1, depending on what else is in the dish. There's no math for that.

**适量 (to taste / as needed).** Mum's recipes have 适量 dotted all over them. The script can't parse that because it's not a number. I've been manually replacing obvious ones (适量 salt becomes 1 tsp, 适量 oil becomes 2 tbsp) but it's tedious. The regex fails silently and just passes the line through unchanged, which is better than crashing but not ideal.

**Weights vs volumes.** Some ingredients are in grams, some in tablespoons, some in cups. Scaling works fine mathematically but doesn't account for density. If I scale up a recipe from volume to volume, that's okay. But if mum wrote "3 tbsp doubanjiang" and I'm scaling from 8 to 6 people, the script gives me 2.25 tbsp, which I then have to convert to grams to check against my [[Pantry]].

- [x] Handle basic grams, teaspoons, tablespoons
- [ ] Better egg logic - detect "eggs" and ask user
- [ ] Parse Chinese units (个 for objects, 汤匙 for spoon)
- [ ] Smart rounding (don't output 0.33 tsp, convert to ml or grams)
- [ ] Detect 适量 and flag for manual review

## To do

The script works for simple cases but needs refinement before it's actually useful for the recipe repo. Main thing is figuring out the unit conversion properly - I should probably just keep everything in grams and ml internally, then convert to the original unit at the end.

Also should add a mode where it reads from the recipe repo directly, pulls the serving size from the metadata, and outputs YAML-formatted scaled recipes. That would be cleaner than running it from the command line each time.
