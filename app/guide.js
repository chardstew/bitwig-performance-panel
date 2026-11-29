const dialog = document.querySelector("#gallery-dialog");
const image = document.querySelector("#gallery-image");
const caption = document.querySelector("#gallery-caption");
const stage = document.querySelector(".gallery-stage");

const triggers = Array.from(document.querySelectorAll(".gallery-open"));
const previous = document.querySelector("#gallery-prev");
const next = document.querySelector("#gallery-next");
let currentIndex = 0;

function showImage(index) {
  if (index < 0 || index >= triggers.length) return;
  currentIndex = index;
  const { image: src, alt, caption: text } = triggers[index].dataset;
  image.src = src;
  image.alt = alt;
  caption.textContent = text;
  previous.disabled = index === 0;
  next.disabled = index === triggers.length - 1;
  dialog.classList.remove("zoomed");
  stage.scrollTo(0, 0);
}

triggers.forEach((trigger, index) => {
  trigger.addEventListener("click", () => {
    showImage(index);
    dialog.showModal();
  });
});

previous.addEventListener("click", () => showImage(currentIndex - 1));
next.addEventListener("click", () => showImage(currentIndex + 1));
dialog.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  showImage(currentIndex + (event.key === "ArrowLeft" ? -1 : 1));
});

document.querySelector("#gallery-close").addEventListener("click", () => dialog.close());
document.querySelector("#gallery-zoom").addEventListener("click", () => dialog.classList.toggle("zoomed"));
dialog.addEventListener("pointerdown", (event) => {
  const bounds = dialog.getBoundingClientRect();
  const outside = event.clientX < bounds.left || event.clientX > bounds.right
    || event.clientY < bounds.top || event.clientY > bounds.bottom;
  if (outside || event.target === dialog) dialog.close();
});
dialog.addEventListener("close", () => {
  dialog.classList.remove("zoomed");
  image.removeAttribute("src");
});
