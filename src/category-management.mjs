export const DEFAULT_CATEGORY_ID = 'reading';

export function validateCategoryName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 40) throw new Error('请输入 1–40 个字符的类别名称。');
  return name;
}
export function assertCategoryUnique(categories, name, exceptId) {
  if (categories.some(c => c.id !== exceptId && c.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error('类别名称已存在。');
  }
}
function editableCategory(categories, id) {
  if (id === DEFAULT_CATEGORY_ID) throw new Error('未分类是系统保留类别。');
  const category = categories.find(c => c.id === id);
  if (!category) throw new Error('类别不存在。');
  return category;
}
export function renameCategory(categories, id, rawName) {
  const category = editableCategory(categories, id);
  const name = validateCategoryName(rawName);
  assertCategoryUnique(categories, name, id);
  if (category.name === name) return categories;
  return categories.map(c => c.id === id ? {...c, name} : c);
}
export function deleteCategory(categories, books, id) {
  editableCategory(categories, id);
  if (!categories.some(c => c.id === DEFAULT_CATEGORY_ID)) throw new Error('未分类不存在，无法安全迁移记录。');
  let moved = 0;
  const nextBooks = books.map(book => {
    if (book.shelfId !== id) return book;
    moved++;
    return {...book, shelfId: DEFAULT_CATEGORY_ID};
  });
  return {shelves: categories.filter(c => c.id !== id), books: nextBooks, moved};
}
export function categoryCounts(books) {
  const counts = new Map();
  for (const book of books) if (book.tracked === true) {
    counts.set(book.shelfId, (counts.get(book.shelfId) || 0) + 1);
  }
  return counts;
}
