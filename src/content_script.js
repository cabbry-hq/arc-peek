// import Mellowtel from "mellowtel";
// (async () => {
//    const mellowtel = new Mellowtel("f4b8d4f8");
//    await mellowtel.initContentScript();
// })();

// Load user preferences and add event listeners accordingly
chrome.storage.sync.get({ enableDrag: true, enableShiftClick: true }, (items) => {
   if (items.enableDrag) {
      document.addEventListener("drag", (event) => run(event.target));
   }
   if (items.enableShiftClick) {
      document.addEventListener("click", (event) => {
         if (!event.shiftKey) return;
         event.preventDefault();
         run(event.target);
      });
   }
});

let active = false;
let animationOption = "slideIn";

// Load animation option
chrome.storage.sync.get({ animationOption: "slideIn" }, (items) => {
   animationOption = items.animationOption;
});

function run(element) {
   if (element == null || active) return;
   if (element.localName != "a") return run(element.parentElement);
   active = true;
   const beforeOverflow = document.body.style.overflow;
   document.body.style.overflow = "hidden";

   const href = element.href;
   const hrefWithoutProtocol = href.replace(/(http|https):\/\//g, "");
   const iframe = document.createElement("iframe");
   iframe.classList.add(animationOption);

   const delay = animationOption === "growIn" ? 450 : 150;
   chrome.runtime.sendMessage(
      {
         action: "add",
         value: hrefWithoutProtocol,
      },
      () => setTimeout(() => (iframe.src = href), delay)
   );

   const root = document.createElement("div");
   const wrapper = document.createElement("div");
   const wrapperButton = document.createElement("div");
   const button1 = document.createElement("button");
   const button2 = document.createElement("button");

   root.addEventListener("click", (e) => (e.target == root ? remove() : null));
   button1.addEventListener("click", remove);
   button2.addEventListener("click", () => remove(void window.open(href, "_blank")));

   let top = document.documentElement.scrollTop + "px";
   root.style.top = top;

   iframe.src = "about:blank";
   root.id = "__ArcPeek__CHROME_EXTENSION__";
   // iframe.onerror = (e) => console.log(e);
   wrapper.classList.add("wrapper");
   wrapper.classList.add(animationOption);
   wrapperButton.classList.add("wrapperButton");

   if (animationOption === "growIn") {
      const rect = element.getBoundingClientRect();
      console.log(rect);

      wrapper.style.left = rect.left + "px";
      wrapper.style.top = rect.top + "px";
      wrapper.style.width = rect.width + "px";
      wrapper.style.height = rect.height + "px";
   }

   wrapper.append(iframe);
   wrapper.append(wrapperButton);
   root.append(wrapper);

   button1.innerHTML = `<svg height="20px" viewBox="0 -960 960 960" width="20px" fill="#5f6368"><path d="m256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z"/></svg>`;
   button2.innerHTML = `<svg height="20px" viewBox="0 -960 960 960" width="20px" fill="#5f6368"><path d="M120-120v-320h80v184l504-504H520v-80h320v320h-80v-184L256-200h184v80H120Z"/></svg>`;
   wrapperButton.append(button1);
   wrapperButton.append(button2);

   document.body.append(root);

   // Animation logic

   function remove() {
      chrome.runtime.sendMessage({ action: "remove", value: hrefWithoutProtocol }, () => {});
      root.remove(void (active = false));
      document.body.style.overflow = beforeOverflow;
   }
}
