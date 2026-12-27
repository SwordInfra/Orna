// A fixture login must not use a library document that is intentionally
// destroyed on an account transition. Keep the credential injection in a
// disposable, non-library extension page; reopen the library afterward.
export async function setFixtureCredential(page,credential){
  const context=page.context(),url=page.url();
  // Node's URL.origin is "null" for chrome-extension:; preserve host.
  const extension=new URL(url);
  const control=await context.newPage();
  try{
    await control.goto(extension.protocol+'//'+extension.host+'/src/privacy.html');
    await page.close();
    await control.evaluate(c=>chrome.storage.local.set({swordlabAccountCredential:c}),credential);
    const next=await context.newPage();
    // Signed-in library tabs now open Reading Activity by default. The
    // fixtures using this helper exercise the full record list.
    extension.hash='records';
    await next.goto(extension.href);
    await next.waitForSelector('#category-filter .category-trigger');
    return next;
  }finally{await control.close();}
}
