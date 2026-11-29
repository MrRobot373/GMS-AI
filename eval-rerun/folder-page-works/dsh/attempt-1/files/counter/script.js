(function () {
  "use strict";

  var STORAGE_KEY = "counter.value";

  var valueEl = document.getElementById("counter-value");
  var minusBtn = document.getElementById("btn-minus");
  var plusBtn = document.getElementById("btn-plus");
  var resetBtn = document.getElementById("btn-reset");

  function loadValue() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw === null) return 0;
      var parsed = parseInt(raw, 10);
      return isNaN(parsed) ? 0 : parsed;
    } catch (err) {
      return 0;
    }
  }

  function saveValue(value) {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(value));
    } catch (err) {
      /* storage unavailable (e.g. privacy mode); keep the in-memory value */
    }
  }

  function render(value) {
    valueEl.textContent = String(value);
  }

  var current = loadValue();
  render(current);

  function setValue(next) {
    current = next;
    render(current);
    saveValue(current);
  }

  plusBtn.addEventListener("click", function () {
    setValue(current + 1);
  });

  minusBtn.addEventListener("click", function () {
    setValue(current - 1);
  });

  resetBtn.addEventListener("click", function () {
    setValue(0);
  });
})();
