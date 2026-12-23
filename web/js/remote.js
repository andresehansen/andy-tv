/**
 * ANDY-TV — Navegación completa de Control Remoto Android TV
 */
(function (root) {
  "use strict";

  let deps = {};
  let numericBuffer = "";
  let numericTimer = null;

  function isPlayerOpen() {
    const vp = document.getElementById("view-player");
    return !!(vp && vp.style.display === "flex");
  }

  function hasLongerChannelPrefix(prefix, channels) {
    return channels.some(ch => {
      const s = String(ch.number);
      return s.length > prefix.length && s.startsWith(prefix);
    });
  }

  function handleNumericKey(digit) {
    const channels = deps.getChannels ? deps.getChannels() : [];
    if (!channels.length) return;
    numericBuffer += digit;
    clearTimeout(numericTimer);

    const exact = channels.find(c => String(c.number) === numericBuffer);
    deps.showToast({ number: numericBuffer, name: exact ? exact.name : "Buscando canal..." });

    const waitMs = hasLongerChannelPrefix(numericBuffer, channels) ? 1100 : 260;
    numericTimer = setTimeout(() => {
      const num = parseInt(numericBuffer, 10);
      numericBuffer = "";
      const idx = channels.findIndex(c => c.number === num);
      if (idx >= 0) {
        if (isPlayerOpen()) root.AndyPlayer.openChannel(idx);
        else deps.openPlayerForIndex(idx);
      }
    }, waitMs);
  }

  function findVerticalNeighborIndex(rects, activeIdx, direction) {
    if (!rects || activeIdx < 0 || activeIdx >= rects.length) return -1;
    const cur = rects[activeIdx];
    const curCx = (cur.left + cur.right) / 2;
    const candidates = [];
    for (let i = 0; i < rects.length; i++) {
      if (i === activeIdx) continue;
      const r = rects[i];
      if (direction === "down" && r.top >= cur.bottom - 8) {
        candidates.push({ i, gap: r.top - cur.bottom, rowY: r.top, cx: (r.left + r.right) / 2 });
      } else if (direction === "up" && r.bottom <= cur.top + 8) {
        candidates.push({ i, gap: cur.top - r.bottom, rowY: r.bottom, cx: (r.left + r.right) / 2 });
      }
    }
    if (!candidates.length) return -1;
    let minGap = Infinity;
    for (const c of candidates) {
      if (c.gap < minGap) minGap = c.gap;
    }
    // Considerar todas las tarjetas pertenecientes a la misma fila visual más cercana
    const nearestRow = candidates.filter(c => c.gap <= minGap + 18);
    let best = nearestRow[0];
    let bestDx = Math.abs(best.cx - curCx);
    for (let j = 1; j < nearestRow.length; j++) {
      const dx = Math.abs(nearestRow[j].cx - curCx);
      if (dx < bestDx) { bestDx = dx; best = nearestRow[j]; }
    }
    return best.i;
  }

  function handleHomeArrows(key) {
    const headerBtns = Array.from(document.querySelectorAll("#view-home .header-action-btn"));
    const cards = Array.from(document.querySelectorAll("#channels-container .channel-card"));
    const active = document.activeElement;
    const hIdx = headerBtns.indexOf(active);
    const cIdx = cards.indexOf(active);

    const genreBtns = Array.from(document.querySelectorAll("#genre-filter-bar .genre-pill"));
    const gIdx = genreBtns.indexOf(active);

    if (cIdx >= 0) {
      if (key === "ArrowRight" && cIdx + 1 < cards.length) cards[cIdx + 1].focus();
      else if (key === "ArrowLeft" && cIdx - 1 >= 0) cards[cIdx - 1].focus();
      else if (key === "ArrowDown") {
        const rects = cards.map(el => el.getBoundingClientRect());
        const nextIdx = findVerticalNeighborIndex(rects, cIdx, "down");
        if (nextIdx >= 0) cards[nextIdx].focus();
      } else if (key === "ArrowUp") {
        const rects = cards.map(el => el.getBoundingClientRect());
        const prevIdx = findVerticalNeighborIndex(rects, cIdx, "up");
        if (prevIdx >= 0) {
          cards[prevIdx].focus();
        } else if (genreBtns.length) {
          (genreBtns.find(b => b.classList.contains("active")) || genreBtns[0]).focus();
        } else if (headerBtns.length) {
          headerBtns[0].focus();
        }
      }
    } else if (gIdx >= 0) {
      if (key === "ArrowRight" && gIdx + 1 < genreBtns.length) genreBtns[gIdx + 1].focus();
      else if (key === "ArrowLeft" && gIdx - 1 >= 0) genreBtns[gIdx - 1].focus();
      else if (key === "ArrowDown" && cards.length) cards[0].focus();
      else if (key === "ArrowUp" && headerBtns.length) headerBtns[0].focus();
    } else if (hIdx >= 0) {
      if (key === "ArrowRight" && hIdx + 1 < headerBtns.length) headerBtns[hIdx + 1].focus();
      else if (key === "ArrowLeft" && hIdx - 1 >= 0) headerBtns[hIdx - 1].focus();
      else if (key === "ArrowDown") {
        if (genreBtns.length) (genreBtns.find(b => b.classList.contains("active")) || genreBtns[0]).focus();
        else if (cards.length) cards[0].focus();
      }
    } else if (cards.length) {
      cards[0].focus();
    } else if (genreBtns.length) {
      genreBtns[0].focus();
    } else if (headerBtns.length) {
      headerBtns[0].focus();
    }
  }

  function handlePlayerOverlayArrows(key) {
    const sideBtns = Array.from(document.querySelectorAll("#channel-selector-bar .btn-bar-channel"));
    const barBtns = Array.from(document.querySelectorAll("#unified-controls-row .btn-dvr"))
      .filter(b => b.style.display !== "none");

    const active = document.activeElement;
    const sIdx = sideBtns.indexOf(active);
    const bIdx = barBtns.indexOf(active);

    if (sIdx >= 0) {
      if (key === "ArrowDown") {
        if (sIdx + 1 < sideBtns.length) sideBtns[sIdx + 1].focus();
        else if (barBtns.length) barBtns[0].focus();
      } else if (key === "ArrowUp") {
        if (sIdx - 1 >= 0) sideBtns[sIdx - 1].focus();
      } else if (key === "ArrowRight" && barBtns.length) {
        // Salta directo a la barra inferior unificada de botones
        barBtns[0].focus();
      }
      return;
    }

    if (bIdx >= 0) {
      if (key === "ArrowRight") barBtns[(bIdx + 1) % barBtns.length].focus();
      else if (key === "ArrowLeft") {
        if (bIdx - 1 >= 0) barBtns[bIdx - 1].focus();
        else if (sideBtns.length) (sideBtns[root.AndyPlayer.getCurrentIndex()] || sideBtns[0]).focus();
      } else if (key === "ArrowUp" && sideBtns.length) {
        (sideBtns[root.AndyPlayer.getCurrentIndex()] || sideBtns[0]).focus();
      }
      return;
    }

    if (sideBtns.length) (sideBtns[root.AndyPlayer.getCurrentIndex()] || sideBtns[0]).focus();
    else if (barBtns.length) barBtns[0].focus();
  }

  function handleBack() {
    if (deps.getOpenModal && deps.getOpenModal()) { deps.closeAllModals(); return true; }
    if (isPlayerOpen()) {
      if (deps.isOverlayVisible()) { deps.hideOverlay(); return true; }
      deps.closePlayer();
      return true;
    }
    return false;
  }

  function handleGuideModalArrows(key) {
    const closeBtn = document.getElementById("btn-close-guide");
    const pills = Array.from(document.querySelectorAll("#guide-genre-bar .genre-pill"));
    const rows = Array.from(document.querySelectorAll("#guide-grid-body .guide-channel-btn"));
    const active = document.activeElement;
    const pIdx = pills.indexOf(active);
    const rIdx = rows.indexOf(active);

    if (active === closeBtn) {
      if (key === "ArrowDown") {
        if (pills.length) (pills.find(b => b.classList.contains("active")) || pills[0]).focus();
        else if (rows.length) rows[0].focus();
      }
      return;
    }
    if (pIdx >= 0) {
      if (key === "ArrowRight" && pIdx + 1 < pills.length) pills[pIdx + 1].focus();
      else if (key === "ArrowLeft" && pIdx - 1 >= 0) pills[pIdx - 1].focus();
      else if (key === "ArrowDown" && rows.length) rows[0].focus();
      else if (key === "ArrowUp" && closeBtn) closeBtn.focus();
      return;
    }
    if (rIdx >= 0) {
      if (key === "ArrowDown" && rIdx + 1 < rows.length) {
        rows[rIdx + 1].focus();
        try { rows[rIdx + 1].scrollIntoView({ block: "nearest", behavior: "auto" }); } catch (e) {}
      } else if (key === "ArrowUp") {
        if (rIdx - 1 >= 0) {
          rows[rIdx - 1].focus();
          try { rows[rIdx - 1].scrollIntoView({ block: "nearest", behavior: "auto" }); } catch (e) {}
        } else if (pills.length) {
          (pills.find(b => b.classList.contains("active")) || pills[0]).focus();
        } else if (closeBtn) {
          closeBtn.focus();
        }
      }
      return;
    }
    if (rows.length) rows[0].focus();
    else if (pills.length) pills[0].focus();
  }

  function onKeyDown(e) {
    const modal = deps.getOpenModal ? deps.getOpenModal() : null;
    const playerOpen = isPlayerOpen();

    if (e.key === "Escape" || (e.key === "Backspace" && document.activeElement.tagName !== "INPUT")) {
      if (handleBack()) { e.preventDefault(); return; }
    }
    if (modal) {
      if (modal.id === "guide-modal" && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        handleGuideModalArrows(e.key);
      }
      return;
    }

    const isChUp = e.key === "ChannelUp" || e.key === "PageUp" || e.keyCode === 166 || e.keyCode === 427;
    const isChDown = e.key === "ChannelDown" || e.key === "PageDown" || e.keyCode === 167 || e.keyCode === 428;
    if (isChUp || isChDown) {
      e.preventDefault();
      if (!e.repeat) {
        if (!playerOpen) deps.openPlayerForIndex(0);
        else root.AndyPlayer.changeChannelRelative(isChUp ? 1 : -1);
      }
      return;
    }

    if (playerOpen) {
      if (e.key === "s" || e.key === "S" || e.keyCode === 185) { e.preventDefault(); root.AndyPlayer.switchChannelSourceManual(); return; }
      if (e.key === "z" || e.key === "Z" || e.keyCode === 186) { e.preventDefault(); root.AndyPlayer.cycleAspectRatio(); return; }
      if (e.key === "f" || e.key === "F" || e.keyCode === 183) { e.preventDefault(); deps.toggleFavorite(root.AndyPlayer.getCurrentIndex()); return; }
      if ((e.key === "r" || e.key === "R" || e.keyCode === 184) && root.AndyPlayer.getPreviousIndex() !== null) {
        e.preventDefault(); root.AndyPlayer.openChannel(root.AndyPlayer.getPreviousIndex()); return;
      }
    }

    if (/^[0-9]$/.test(e.key) && document.activeElement.tagName !== "INPUT") {
      e.preventDefault();
      if (playerOpen && e.key === "0" && !numericBuffer && root.AndyPlayer.getPreviousIndex() !== null) {
        root.AndyPlayer.openChannel(root.AndyPlayer.getPreviousIndex()); return;
      }
      handleNumericKey(e.key);
      return;
    }

    if (!playerOpen) {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) { e.preventDefault(); handleHomeArrows(e.key); }
      else if (e.key === "f" || e.key === "F") {
        const card = document.activeElement;
        if (card && card.dataset && card.dataset.channelIndex != null) { e.preventDefault(); deps.toggleFavorite(Number(card.dataset.channelIndex)); }
      }
      return;
    }

    const fullOpen = deps.isFullMenuVisible ? deps.isFullMenuVisible() : deps.isOverlayVisible();
    if (!fullOpen) {
      // Las flechas laterales ◄ / ► NO retroceden ni avanzan (reservado exclusivamente para ⏮ y ⏭).
      // Cualquier flecha o OK abre la Mini-Guía y la barra inferior de controles.
      if (["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Enter"].includes(e.key)) {
        e.preventDefault();
        deps.revealOverlay(false, false);
        const sideBtns = Array.from(document.querySelectorAll("#channel-selector-bar .btn-bar-channel"));
        const target = sideBtns[root.AndyPlayer.getCurrentIndex()] || sideBtns[0];
        if (target) target.focus();
      }
    } else {
      deps.revealOverlay(false, false);
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) { e.preventDefault(); handlePlayerOverlayArrows(e.key); }
    }
  }

  root.onAndroidBackPressed = () => handleBack();
  root.onAndroidChannelUp = () => {
    if (deps.getOpenModal && deps.getOpenModal()) return;
    if (!isPlayerOpen()) deps.openPlayerForIndex(0);
    else root.AndyPlayer.changeChannelRelative(1);
  };
  root.onAndroidChannelDown = () => {
    if (deps.getOpenModal && deps.getOpenModal()) return;
    if (!isPlayerOpen()) deps.openPlayerForIndex(0);
    else root.AndyPlayer.changeChannelRelative(-1);
  };
  root.onAndroidColorKey = (color) => {
    if (deps.getOpenModal && deps.getOpenModal()) return;
    const playerOpen = isPlayerOpen();
    if (color === "yellow" && playerOpen) {
      root.AndyPlayer.switchChannelSourceManual();
    } else if (color === "red") {
      if (playerOpen) {
        deps.toggleFavorite(root.AndyPlayer.getCurrentIndex());
      } else {
        const card = document.activeElement;
        if (card && card.dataset && card.dataset.channelIndex != null) deps.toggleFavorite(Number(card.dataset.channelIndex));
      }
    } else if (color === "green" && playerOpen && root.AndyPlayer.getPreviousIndex() !== null) {
      root.AndyPlayer.openChannel(root.AndyPlayer.getPreviousIndex());
    } else if (color === "blue" && playerOpen) {
      root.AndyPlayer.cycleAspectRatio();
    }
  };

  function init(options) {
    deps = options || {};
    window.addEventListener("keydown", onKeyDown);
  }

  root.AndyRemote = { init, hasLongerChannelPrefix, _internals: { findVerticalNeighborIndex } };
})(typeof window !== "undefined" ? window : globalThis);
