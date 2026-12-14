document.addEventListener("DOMContentLoaded", () => {
   chrome.storage.sync.get(
      {
         enableDrag: true,
         enableShiftClick: true,
         animationOption: "slide",
      },
      (items) => {
         console.log("Loaded settings:", items);
         document.getElementById("dragToggle").checked = items.enableDrag;
         document.getElementById("shiftClickToggle").checked = items.enableShiftClick;
         if (items.animationOption === "growIn") {
            document.getElementById("growRadio").checked = true;
         } else {
            document.getElementById("slideRadio").checked = true;
         }
      }
   );

   function showRefreshWarning() {
      const warning = document.getElementById("refreshWarning");
      warning.style.display = "block";
      clearTimeout(warning._hideTimeout);
      warning._hideTimeout = setTimeout(() => {
         warning.style.display = "none";
      }, 3500);
   }

   document.getElementById("dragToggle").addEventListener("change", (e) => {
      chrome.storage.sync.set({ enableDrag: e.target.checked });
      showRefreshWarning();
   });
   document.getElementById("shiftClickToggle").addEventListener("change", (e) => {
      chrome.storage.sync.set({ enableShiftClick: e.target.checked });
      showRefreshWarning();
   });
   document.getElementById("slideRadio").addEventListener("change", (e) => {
      if (e.target.checked) {
         chrome.storage.sync.set({ animationOption: "slideIn" });
         showRefreshWarning();
      }
   });
   document.getElementById("growRadio").addEventListener("change", (e) => {
      if (e.target.checked) {
         chrome.storage.sync.set({ animationOption: "growIn" });
         showRefreshWarning();
      }
   });
});
