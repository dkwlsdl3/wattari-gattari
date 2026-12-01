function markPath({ tool, points, width }) {
  const path = new Path2D();
  const [start] = points, end = points.at(-1);
  const dx = end.x - start.x, dy = end.y - start.y;
  if (tool === "rectangle") {
    path.rect(start.x, start.y, dx, dy);
  } else if (tool === "ellipse") {
    path.ellipse(start.x + dx / 2, start.y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, 2 * Math.PI);
  } else {
    path.moveTo(start.x, start.y);
    for (const point of points.slice(1)) path.lineTo(point.x, point.y);
    if (tool === "arrow" && (dx || dy)) {
      const angle = Math.atan2(dy, dx), head = Math.min(width * 4, Math.hypot(dx, dy) * .45);
      for (const side of [-1, 1]) {
        const edge = angle + side * Math.PI / 6;
        path.moveTo(end.x, end.y);
        path.lineTo(end.x - Math.cos(edge) * head, end.y - Math.sin(edge) * head);
      }
    } else if (points.every(point => point.x === start.x && point.y === start.y)) {
      path.lineTo(start.x + .01, start.y);
    }
  }
  return path;
}

export function initImageEditor(dialog) {
  const canvas = dialog.querySelector("canvas"), context = canvas.getContext("2d");
  const tools = [...dialog.querySelectorAll("[data-tool]")];
  const color = dialog.querySelector("#image-mark-color"), width = dialog.querySelector("#image-mark-width");
  const undo = dialog.querySelector("#image-mark-undo"), reset = dialog.querySelector("#image-mark-reset");
  const apply = dialog.querySelector("#image-mark-apply"), cancel = dialog.querySelector("#image-mark-cancel");
  const status = dialog.querySelector("#image-mark-status");
  let edit, gesture, tool = "arrow";

  function refresh() {
    const locked = !edit?.ready || edit.saving || Boolean(gesture);
    for (const button of tools) {
      button.disabled = locked;
      button.setAttribute("aria-pressed", button.dataset.tool === tool);
    }
    canvas.dataset.tool = tool;
    color.disabled = width.disabled = locked;
    undo.disabled = locked || !edit.undo.length;
    reset.disabled = locked || !edit.marks.length;
    apply.disabled = locked || !edit.undo.length;
    cancel.disabled = Boolean(edit?.saving);
  }

  function draw() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(edit.image, 0, 0);
    context.lineCap = context.lineJoin = "round";
    const marks = [...edit.marks];
    if (gesture) marks[gesture.index] = gesture.mark;
    for (const mark of marks) {
      context.strokeStyle = mark.color;
      context.lineWidth = mark.width;
      context.globalAlpha = mark.tool === "highlighter" ? .34 : 1;
      context.stroke(markPath(mark));
    }
    context.globalAlpha = 1;
  }

  function change(marks) {
    edit.undo.push(edit.marks);
    edit.marks = marks;
    draw();
    refresh();
  }

  function position(event) {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * canvas.width / rect.width;
    const y = (event.clientY - rect.top) * canvas.height / rect.height;
    return { x: Math.max(0, Math.min(canvas.width, x)), y: Math.max(0, Math.min(canvas.height, y)) };
  }

  canvas.addEventListener("pointerdown", event => {
    if (!edit?.ready || edit.saving || gesture || event.button !== 0) return;
    const start = position(event), scale = canvas.width / canvas.getBoundingClientRect().width;
    const penWidth = Number(width.value) * scale;
    let index = edit.marks.length;
    let mark = { tool, points: [start, start], color: color.value, width: tool === "highlighter" ? penWidth * 3 : penWidth };
    if (tool === "move") {
      index = edit.marks.findLastIndex(item => {
        context.lineWidth = item.width + 12 * scale;
        const path = markPath(item);
        return context.isPointInStroke(path, start.x, start.y)
          || (["rectangle", "ellipse"].includes(item.tool) && context.isPointInPath(path, start.x, start.y));
      });
      if (index < 0) return;
      mark = edit.marks[index];
    }
    gesture = { index, mark, start, pointer: event.pointerId };
    canvas.setPointerCapture(event.pointerId);
    draw();
    refresh();
  });

  function move(event) {
    const point = position(event);
    if (tool === "move") {
      const mark = edit.marks[gesture.index], dx = point.x - gesture.start.x, dy = point.y - gesture.start.y;
      gesture.mark = { ...mark, points: mark.points.map(pos => ({ x: pos.x + dx, y: pos.y + dy })) };
    } else if (tool === "pen" || tool === "highlighter") {
      gesture.mark.points.push(point);
    } else {
      gesture.mark.points[1] = point;
    }
  }
  canvas.addEventListener("pointermove", event => {
    if (event.pointerId !== gesture?.pointer) return;
    move(event);
    draw();
  });
  canvas.addEventListener("pointerup", event => {
    if (event.pointerId !== gesture?.pointer) return;
    move(event);
    const { mark, index } = gesture;
    gesture = undefined;
    const marks = [...edit.marks];
    marks[index] = mark;
    change(marks);
  });
  canvas.addEventListener("lostpointercapture", event => {
    if (event.pointerId !== gesture?.pointer) return;
    gesture = undefined;
    draw();
    refresh();
  });

  for (const button of tools) button.onclick = () => { tool = button.dataset.tool; refresh(); };
  undo.onclick = () => {
    edit.marks = edit.undo.pop();
    draw();
    refresh();
  };
  reset.onclick = () => change([]);
  cancel.onclick = () => dialog.close();
  dialog.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === "z" && !undo.disabled) {
      event.preventDefault();
      undo.click();
    }
  });
  dialog.addEventListener("cancel", event => { if (edit?.saving) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    edit = gesture = undefined;
    canvas.width = canvas.height = 1;
  });
  apply.onclick = async () => {
    edit.saving = true;
    status.textContent = "첨부 저장 중…";
    refresh();
    try {
      const png = edit.marks.length ? await new Promise(resolve => canvas.toBlob(resolve, "image/png")) : undefined;
      if (edit.marks.length && !png) throw new Error("편집한 이미지를 PNG로 만들지 못했습니다.");
      await edit.save(png, edit.marks);
      dialog.close();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      edit.saving = false;
      refresh();
    }
  };

  return async function openImage(source, marks, save) {
    if (dialog.open) return;
    const image = new Image(), current = { image, marks, save, undo: [] };
    edit = current;
    canvas.hidden = true;
    status.textContent = "이미지 여는 중…";
    refresh();
    dialog.showModal();
    try {
      image.src = source;
      await image.decode();
      if (edit !== current || !dialog.open) return;
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.hidden = false;
      current.ready = true;
      draw();
      status.textContent = "";
    } catch {
      if (edit === current) status.textContent = "첨부 이미지를 열 수 없습니다.";
    } finally {
      if (edit === current) refresh();
    }
  };
}
