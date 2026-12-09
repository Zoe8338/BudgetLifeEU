const FOOD_TERMS = [
  "food", "aliment", "comest", "bebida", "boisson", "getrank", "napoj", "jedzenie", "jidel", "jedlo", "hrana", "mancare",
  "mercearia", "grocery", "drink", "padaria", "bakery", "pastelaria", "congelad", "frozen", "latic", "dairy", "queijo", "cheese",
  "iogurte", "yogurt", "leite", "milk", "carne", "meat", "peixe", "fish", "fruta", "fruit", "legume", "vegetable", "horticola",
  "snack", "bolacha", "biscuit", "cookie", "chocolate", "cereal", "arroz", "rice", "acucar", "sugar", "cafe", "coffee", "cha", "tea",
  "sumo", "juice", "suco", "refrigerante", "soda", "cerveja", "beer", "vinho", "wine", "azeite", "olive oil", "oleo alimentar",
  "molho", "sauce", "sopa", "soup", "conserva", "racao", "pet food", "petisco", "croquete", "pepsi", "vallado", "oliveira da serra",
  "terra nossa", "pastelaria suica", "vitalis", "chupa chups", "trolli", "lindt", "haribo", "pringles", "oreo", "takis", "chio",
  "dulcesol", "snacks of the world", "natural happiness", "palazzo regular", "xxl nutrition",
];

export function isFoodProduct(item: { title: string; brandName?: string | null; category?: string | null; description?: string | null }): boolean {
  const text = [item.title, item.brandName, item.category, item.description]
    .filter(Boolean).join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return FOOD_TERMS.some((term) => text.includes(term));
}
