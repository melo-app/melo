// 사용자가 지운 내 음식인지. 폴더 상세 응답에는 is_deleted가 있지만 검색에서 새로 담은 음식에는 없다
export function isDeletedMenu(menu: object) {
  return "is_deleted" in menu && menu.is_deleted === 1;
}
