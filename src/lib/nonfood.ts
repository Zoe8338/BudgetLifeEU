const FOOD_WORDS = new Set([
  "food", "grocery", "drink", "frozen", "dairy", "cheese", "yogurt", "milk", "meat", "fish", "fruit", "vegetable",
  "snack", "biscuit", "cookie", "chocolate", "cereal", "rice", "sugar", "coffee", "tea", "juice", "soda", "beer",
  "wine", "sauce", "soup", "pepsi", "vallado", "vitalis", "trolli", "lindt", "haribo", "pringles", "oreo", "takis",
  "chio", "dulcesol", "racao", "sumo", "suco", "cha", "meat", "queijo", "leite", "carne", "peixe", "fruta", "arroz",
  "acucar", "cafe", "cerveja", "vinho", "azeite", "molho", "sopa", "croquete", "pepsi",
]);

// These are language stems that only count when they begin a whole word.
// This avoids substring collisions such as "cha" matching "charger".
const FOOD_STEMS = [
  "aliment", "comest", "bebida", "boisson", "getrank", "napoj", "jedzenie", "jidel", "jedlo", "hrana", "mancare",
  "mercearia", "padaria", "pastelaria", "congelad", "latic", "iogurt", "queijo", "leite", "carne", "peixe", "fruta",
  "legum", "horticol", "bolacha", "biscoit", "chocolat", "cereal", "arroz", "acucar", "cafe", "sumo", "refrigerante",
  "cervej", "vinho", "azeite", "racao", "petisco", "croquet",
];

const FOOD_BRANDS = [
  "oliveira da serra", "terra nossa", "pastelaria suica", "olive oil", "oleo alimentar", "pet food", "chupa chups",
  "snacks of the world", "natural happiness", "palazzo regular", "xxl nutrition",
];

function normalizedWords(values: (string | null | undefined)[]): string[] {
  return values.filter(Boolean).join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export function isFoodProduct(item: { title: string; titleEn?: string | null; brandName?: string | null; category?: string | null }): boolean {
  const words = normalizedWords([item.title, item.titleEn, item.brandName, item.category]);
  const wordSet = new Set(words);
  if ([...FOOD_WORDS].some((word) => wordSet.has(word))) return true;
  if (FOOD_STEMS.some((stem) => words.some((word) => word.startsWith(stem)))) return true;
  const padded = ` ${words.join(" ")} `;
  return FOOD_BRANDS.some((phrase) => padded.includes(` ${phrase} `));
}
