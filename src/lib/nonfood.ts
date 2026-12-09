const FOOD_WORDS = new Set([
  "food", "grocery", "alimento", "alimentos", "hrana", "drink", "frozen", "dairy", "cheese", "yogurt", "milk", "meat", "fish", "fruit", "vegetable", "alimento", "alimentos", "hrana",
  "snack", "biscuit", "cookie", "chocolate", "cereal", "rice", "sugar", "coffee", "tea", "juice", "soda", "beer",
  "wine", "sauce", "soup", "pepsi", "vallado", "vitalis", "trolli", "lindt", "haribo", "pringles", "oreo", "takis",
  "chio", "dulcesol", "racao", "sumo", "suco", "cha", "meat", "queijo", "leite", "carne", "peixe", "fruta", "arroz",
  "acucar", "cafe", "cerveja", "vinho", "azeite", "molho", "sopa", "croquete",
]);

// These are language stems that only count when they begin a whole word.
// This avoids substring collisions such as "cha" matching "charger".
const FOOD_STEMS = [
  "comest", "bebida", "boisson", "napoj", "jedzenie", "jidel", "jedlo", "mancare",
  "mercearia", "padaria", "pastelaria", "congelad", "latic", "iogurt", "queijo", "carne", "peixe", "fruta",
  "legum", "horticol", "bolacha", "biscoit", "chocolat", "cereal", "arroz", "acucar", "cafe", "sumo", "refrigerante",
  "cervej", "vinho", "azeite", "racao", "petisco", "croquet",
];

const FOOD_CATEGORY_WORDS = new Set(["alimentacao", "alimentacion", "alimentation", "comida", "boissons", "getranke", "bebidas", "napoje"]);

const FOOD_BRANDS = [
  "oliveira da serra", "terra nossa", "pastelaria suica", "olive oil", "oleo alimentar", "pet food", "chupa chups",
  "snacks of the world", "natural happiness", "palazzo regular", "xxl nutrition",
];

function normalizedWords(values: (string | null | undefined)[]): string[] {
  return values.filter(Boolean).join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

const NONFOOD_TITLE_CUES = new Set([
  "machine", "machines", "maquina", "maquinas", "automat", "batidora", "blender", "mixeur", "mixer", "liquidificador", "cafetier", "cafetiere", "cafetera", "cafeteira",
  "grinder", "moulin", "molinillo", "molino", "processor", "procesador", "processador", "deshydrator", "deshydrateur", "dehydrator",
  "deshidratador", "refrigerator", "refrigerador", "fridge", "refrigerateur", "slicer", "rallador", "grater", "rape",
  "coupe", "press", "moule", "moules", "mold", "mould", "verres", "copos", "vasos", "glasses", "drinkware", "container",
  "contenedor", "recipiente", "boite", "caja", "storage", "holder", "support", "shelf", "estante", "rangement",
  "capsule", "station", "ladder", "leiter", "escalera", "escada", "lamp", "lampe", "svietidlo", "luz", "led",
  "poele", "sarten", "pánev", "pot", "kettle", "jarro", "chaleira", "teapot", "theiere", "accessoire",
  "accessory", "acessório", "utensil", "utensils", "spoon", "spoons", "colher", "colheres", "tijeras", "tool", "tools", "lunchbox", "boite", "recipiente",
]);

export function isFoodProduct(item: { title: string; titleEn?: string | null; brandName?: string | null; category?: string | null }): boolean {
  const titleWords = normalizedWords([item.title, item.titleEn]);
  if (titleWords.some((word) => NONFOOD_TITLE_CUES.has(word) || word.endsWith("automat"))) return false;
  const categoryWords = new Set(normalizedWords([item.category]));
  if ([...FOOD_CATEGORY_WORDS].some((word) => categoryWords.has(word))) return true;
  const words = normalizedWords([item.title, item.titleEn, item.brandName, item.category]);
  const wordSet = new Set(words);
  if ([...FOOD_WORDS].some((word) => wordSet.has(word))) return true;
  if (FOOD_STEMS.some((stem) => words.some((word) => word.startsWith(stem)))) return true;
  const padded = ` ${words.join(" ")} `;
  return FOOD_BRANDS.some((phrase) => padded.includes(` ${phrase} `));
}
