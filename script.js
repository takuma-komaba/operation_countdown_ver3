const setupEls = {
  fetchStatus: document.getElementById("fetchStatus"),
  refreshButton: document.getElementById("refreshButton")
};

initializeLauncher();

function initializeLauncher() {
  setupEls.refreshButton.addEventListener("click", () => {
    void launchCountdown(true);
  });
  void launchCountdown(false);
}

async function launchCountdown(force) {
  updateStatus("Fetching latest pass from NORAD...", "loading");
  setRefreshBusy(true);

  try {
    await syncScheduleFromNorad({ force, referenceTime: new Date() });
    updateStatus("Opening countdown...", "success");
    window.location.replace("./display.html");
  } catch (error) {
    console.error("Failed to launch countdown", error);
    updateStatus("Failed to fetch the next pass. Retry to open countdown.", "error");
    setRefreshBusy(false);
  }
}

function updateStatus(message, state) {
  setupEls.fetchStatus.textContent = message;
  setupEls.fetchStatus.dataset.state = state;
}

function setRefreshBusy(isBusy) {
  setupEls.refreshButton.disabled = isBusy;
}
