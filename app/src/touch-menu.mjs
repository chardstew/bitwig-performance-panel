export function suppressDragMenu(event, dragging, liftedAt) {
  const touchMenu = event.pointerType === "touch" || event.sourceCapabilities?.firesTouchEvents === true;
  if (!touchMenu) return false;
  return dragging || (liftedAt !== undefined && event.timeStamp >= liftedAt && event.timeStamp - liftedAt <= 400);
}
