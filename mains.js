// How likely an ingredient is to be the 'main' thing in a dish, 0-100. The
// recipe cards show the highest-scoring ingredients first. Edit freely.
//
// How a tag is scored (see mainIngredients in lib.js):
// - Each phrase is matched as whole words, plurals included ('tomato' finds
//   'Cherry tomatoes')
// - When several phrases match, the one at the end of the tag wins, because
//   that word names the thing ('chilli bean sauce' is a sauce, not a chilli),
//   then the longest ('green beans' beats 'beans')
// - A tag whose last word is in the recipe's name jumps to the top, so 'salt'
//   leads in 'Salt and pepper tofu' and 'apricots' in 'Chicken and apricots'
// - A tag matching nothing here scores 40: an unusual ingredient is more
//   likely to be the point of the dish than a staple
export const MAIN_WEIGHTS = [
  // Proteins: almost always the point of the dish
  [100, ['paneer', 'tofu', 'tempeh', 'halloumi', 'seitan', 'quorn', 'jackfruit', 'falafel', 'chicken', 'turkey', 'duck', 'beef', 'steak', 'mince', 'lamb', 'pork', 'sausage', 'meatballs', 'nuggets', 'fish', 'salmon', 'cod', 'haddock', 'hake', 'tuna', 'mackerel', 'sardines', 'trout', 'sea bass', 'prawn', 'shrimp', 'squid', 'calamari', 'mussels', 'clams', 'crab', 'scallops', 'lobster']],
  [85, ['chickpeas', 'lentils', 'beans', 'butter beans', 'kidney beans', 'black beans', 'cannellini beans', 'borlotti beans', 'haricot beans', 'pinto beans', 'white beans', 'chick peas', 'edamame', 'dal', 'split peas', 'baked beans']],
  [75, ['feta', 'mozzarella', 'ricotta', 'burrata', 'goats cheese', 'feta cheese', 'halloumi cheese', 'gnocchi']],
  [70, ['aubergine', 'cauliflower', 'broccoli', 'mushrooms', 'squash', 'butternut squash', 'pumpkin', 'sweet potatoes', 'potatoes', 'new potatoes', 'leeks', 'courgettes', 'beetroot', 'asparagus', 'fennel', 'celeriac', 'brussels sprouts', 'jerusalem artichokes']],
  [60, ['peppers', 'red peppers', 'bell peppers', 'artichoke', 'artichoke hearts', 'kale', 'cheese', 'cheddar', 'mascarpone', 'bacon', 'ham', 'chorizo', 'pancetta', 'avocado', 'apples', 'cooking apples', 'apricots', 'cherries', 'blueberries', 'raspberries', 'strawberries', 'blackberries', 'bananas', 'mango', 'pears', 'plums', 'peaches', 'rhubarb', 'figs', 'dates', 'cranberries', 'gooseberries']],
  [55, ['spinach', 'cherry tomatoes', 'sweetcorn', 'peas', 'pasta', 'spaghetti', 'penne', 'linguine', 'tagliatelle', 'fusilli', 'rigatoni', 'shells', 'orzo', 'lasagne', 'macaroni', 'noodles', 'rice', 'basmati rice', 'arborio rice', 'quinoa', 'couscous', 'bulgur wheat', 'freekeh', 'pearl barley', 'chocolate', 'white chocolate', 'dark chocolate', 'parsnips', 'swede', 'turnips', 'pak choi', 'samphire', 'okra', 'green beans', 'french beans', 'broad beans', 'mangetout', 'sugar snap peas']],
  [50, ['tomatoes', 'cabbage', 'red cabbage', 'white cabbage', 'savoy cabbage', 'cream cheese', 'wild garlic', 'chocolate chips', 'tortillas', 'wraps']],
  [45, ['eggs', 'carrots', 'lettuce', 'pastry', 'puff pastry', 'filo pastry', 'shortcrust pastry', 'bread', 'pitta', 'naan', 'flatbreads', 'baguette', 'sourdough', 'brioche']],
  [40, ['cucumber', 'cashews', 'walnuts', 'pecans', 'almonds', 'hazelnuts', 'pistachios', 'peanuts', 'nuts', 'peanut butter', 'almond butter', 'sundried tomatoes', 'sun dried tomatoes', 'radishes', 'watercress', 'tenderstem broccoli']],
  [35, ['chopped tomatoes', 'tinned tomatoes', 'plum tomatoes', 'passata', 'coconut milk', 'creamed coconut', 'coconut cream', 'coconut', 'rocket', 'parmesan', 'vegetables', 'frozen vegetables', 'oranges', 'celery']],
  [30, ['lemon', 'lime', 'olives', 'yoghurt', 'cream', 'double cream', 'single cream', 'creme fraiche', 'sour cream', 'pesto', 'anchovies', 'cocoa', 'oats', 'sesame seeds']],
  [25, ['tahini', 'harissa', 'pine nuts', 'red onion', 'mixed seeds', 'pumpkin seeds', 'sunflower seeds']],
  [20, ['spring onions', 'chillies', 'chilli', 'basil', 'cocoa powder', 'miso', 'raisins', 'sultanas']],
  [15, ['onions', 'shallots', 'garlic', 'ginger', 'butter', 'milk', 'breadcrumbs', 'capers', 'peel', 'gherkins']],
  [12, ['parsley', 'coriander', 'mint', 'dill', 'chives', 'thyme', 'rosemary', 'sage', 'oregano', 'tarragon', 'bay leaves', 'bay leaf', 'herbs', 'mixed herbs']],
  [10, ['sauce', 'paste', 'curry paste', 'tomato paste', 'tomato puree', 'ketchup', 'mustard', 'dijon mustard', 'mayonnaise', 'mayo', 'chutney', 'relish', 'dressing', 'soy sauce', 'tamari', 'gochujang', 'honey', 'syrup', 'maple syrup', 'golden syrup', 'jam', 'marmalade', 'vinegar', 'wine', 'white wine', 'red wine', 'nutritional yeast', 'croutons', 'lemongrass', 'zest', 'juice']],
  [8, ['ground', 'ground ginger', 'ground cinnamon', 'ground cumin', 'ground coriander', 'ground nutmeg', 'ground turmeric', 'cumin', 'paprika', 'smoked paprika', 'cinnamon', 'turmeric', 'nutmeg', 'cloves', 'cardamom', 'garam masala', 'curry powder', 'mixed spice', 'allspice', 'chilli flakes', 'chilli powder', 'cayenne pepper', 'fennel seeds', 'cumin seeds', 'mustard seeds', 'star anise', 'five spice', 'za atar', 'sumac']],
  [4, ['flour', 'plain flour', 'self raising flour', 'all purpose flour', 'cornflour', 'cornstarch', 'sugar', 'caster sugar', 'icing sugar', 'brown sugar', 'white sugar', 'baking powder', 'bicarbonate', 'baking soda', 'yeast', 'vanilla', 'vanilla extract', 'extract', 'gelatine']],
  [3, ['oil', 'olive oil', 'sesame oil', 'stock', 'stock cube', 'vegetable stock', 'bouillon']],
  [1, ['salt', 'sea salt', 'black pepper', 'white pepper', 'peppercorns', 'water', 'ice', 'cooking spray']],
];
