const PAGE_SIZE = 12;
const POOL_BUCKET_COUNT = 5;
const ASSIGNMENT_STORAGE_KEY = "contact_cats_assignments_v1";
const POOL_STORAGE_KEY = "contact_cats_pool_v1";
const CONTACTS_STORAGE_KEY = "contact_cats_contacts_v1";
const CONTACTS_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const PREFETCH_DELAY_MS = 500;
const SAVE_ALL_CONCURRENCY = 2;

const AUTH_ERROR_MESSAGES = {
  missing_config:
    "Google OAuth environment variables are not configured yet. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and SESSION_SECRET in your .env or Netlify site settings.",
  access_denied:
    "Google sign-in was cancelled or Contacts access was not granted.",
  invalid_state:
    "Sign-in verification expired. Please try signing in again.",
  callback_failed:
    "Could not complete Google sign-in. Double-check your Google Cloud Console OAuth redirect URI and credentials.",
};

window.contactCatsApp = function contactCatsApp() {
  return {
    // Auth state
    initialized: false,
    checkingAuth: true,
    authenticated: false,
    user: null,
    loggingOut: false,
    authErrorMessage: "",

    // Contacts state
    loadingContacts: false,
    contactsLoadSeq: 0,
    totalContacts: 0,
    contacts: [],
    searchQuery: "",
    currentPage: 1,

    // CATAAS pool & cache state
    catPool: [],
    usedCatIds: new Set(),
    prefetchedCatIds: new Set(),
    poolBucket: Math.floor(Math.random() * POOL_BUCKET_COUNT),
    loadingPool: false,
    poolFetchPromise: null,
    prefetchTimer: null,
    assignments: {},

    // Bulk & UI state
    regenCooldown: false,
    bulkSaving: false,
    bulkCompleted: 0,
    bulkTotal: 0,
    notice: { variant: "success", message: "" },

    async init() {
      if (this.initialized) return;
      this.initialized = true;

      this.consumeAuthErrorFromUrl();
      this.loadAssignmentsFromStorage();
      this.loadPoolFromSession();

      await this.checkAuth();
      if (this.authenticated) {
        // Warm the cat pool in parallel; assignCatsForCurrentPage awaits the shared promise if needed
        void this.ensureCatPool(PAGE_SIZE * 2);
        await this.loadContacts();
      }
    },

    get userInitials() {
      const source = this.user?.name || this.user?.email || "?";
      return source
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() || "")
        .join("");
    },

    get filteredContacts() {
      const q = this.searchQuery.trim().toLowerCase();
      if (!q) return this.contacts;
      return this.contacts.filter((c) => c.searchText.includes(q));
    },

    get totalPages() {
      return Math.max(1, Math.ceil(this.filteredContacts.length / PAGE_SIZE));
    },

    getContactsForPage(pageNum) {
      const safePage = Math.min(Math.max(1, pageNum), this.totalPages);
      const start = (safePage - 1) * PAGE_SIZE;
      return this.filteredContacts.slice(start, start + PAGE_SIZE);
    },

    get pageContacts() {
      return this.getContactsForPage(this.currentPage);
    },

    get unsavedOnPageCount() {
      return this.pageContacts.filter((c) => !c.saved).length;
    },

    get savedOnPageCount() {
      return this.pageContacts.filter((c) => c.saved).length;
    },

    get remainingWithoutPhotoCount() {
      return this.contacts.filter((c) => !c.saved).length;
    },

    get showingSummary() {
      const total = this.filteredContacts.length;
      if (total === 0) return "0 photo-less contacts shown";
      const safePage = Math.min(Math.max(1, this.currentPage), this.totalPages);
      const start = (safePage - 1) * PAGE_SIZE + 1;
      const end = Math.min(start + this.pageContacts.length - 1, total);
      return `Showing ${start}–${end} of ${total} photo-less contact${total === 1 ? "" : "s"}`;
    },

    get bulkProgressPercent() {
      if (this.bulkTotal <= 0) return 0;
      return Math.round((this.bulkCompleted / this.bulkTotal) * 100);
    },

    catImageUrl(catId) {
      if (!catId) return "";
      return `/api/cats/image/${encodeURIComponent(catId)}`;
    },

    syncImageLoaded(el, contact) {
      const expectedSrc = this.catImageUrl(contact.catId);
      const isLoaded = contact.imageLoaded;
      if (!expectedSrc || isLoaded) return;
      this.$nextTick(() => {
        if (
          el.isConnected &&
          el.getAttribute("src") === expectedSrc &&
          el.complete &&
          el.naturalWidth > 0
        ) {
          contact.imageLoaded = true;
          contact.imageError = false;
        }
      });
    },

    consumeAuthErrorFromUrl() {
      const url = new URL(window.location.href);
      const code = url.searchParams.get("auth_error");
      if (!code) return;
      this.authErrorMessage =
        AUTH_ERROR_MESSAGES[code] || `Google sign-in failed (${code}). Please try again.`;
      url.searchParams.delete("auth_error");
      window.history.replaceState({}, "", url.pathname + url.search);
    },

    showNotice(variant, message) {
      this.notice = { variant, message };
    },

    clearNotice() {
      this.notice = { variant: "success", message: "" };
    },

    loadAssignmentsFromStorage() {
      try {
        const raw = localStorage.getItem(ASSIGNMENT_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            this.assignments = parsed;
            for (const catId of Object.values(parsed)) {
              if (typeof catId === "string") this.usedCatIds.add(catId);
            }
          }
        }
      } catch {
        this.assignments = {};
      }
    },

    persistAssignments() {
      try {
        localStorage.setItem(ASSIGNMENT_STORAGE_KEY, JSON.stringify(this.assignments));
      } catch {
        // Ignore quota errors in private browsing
      }
    },

    loadPoolFromSession() {
      try {
        const raw = sessionStorage.getItem(POOL_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            this.catPool = parsed.filter((id) => typeof id === "string" && id.length > 0);
          }
        }
      } catch {
        this.catPool = [];
      }
    },

    persistPoolToSession() {
      try {
        sessionStorage.setItem(POOL_STORAGE_KEY, JSON.stringify(this.catPool.slice(0, 200)));
      } catch {
        // Ignore storage errors
      }
    },

    loadContactsFromSession() {
      try {
        const raw = sessionStorage.getItem(CONTACTS_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return null;
        const currentEmail = this.user?.email || "";
        if (parsed.userEmail !== currentEmail) return null;
        if (typeof parsed.fetchedAt !== "number" || Date.now() - parsed.fetchedAt > CONTACTS_CACHE_TTL_MS) {
          return null;
        }
        if (!Array.isArray(parsed.contacts)) return null;
        return {
          totalContacts: typeof parsed.totalContacts === "number" ? parsed.totalContacts : parsed.contacts.length,
          contacts: parsed.contacts,
        };
      } catch {
        return null;
      }
    },

    persistContactsToSession() {
      try {
        const unsavedContacts = this.contacts
          .filter((c) => !c.saved)
          .map((c) => ({
            resourceName: c.resourceName,
            displayName: c.displayName,
            subtitle: c.subtitle,
            email: c.email,
            phone: c.phone,
            organization: c.organization,
            searchText: c.searchText,
          }));
        sessionStorage.setItem(
          CONTACTS_STORAGE_KEY,
          JSON.stringify({
            userEmail: this.user?.email || "",
            fetchedAt: Date.now(),
            totalContacts: this.totalContacts,
            contacts: unsavedContacts,
          }),
        );
      } catch {
        // Ignore storage errors
      }
    },

    clearContactsFromSession() {
      try {
        sessionStorage.removeItem(CONTACTS_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    },

    hydrateContacts(totalContacts, rawContacts) {
      const previousByKey = new Map(this.contacts.map((c) => [c.resourceName, c]));
      this.totalContacts = totalContacts ?? 0;
      this.contacts = (rawContacts || []).map((c) => {
        const cachedCatId = this.assignments[c.resourceName] || "";
        const prev = previousByKey.get(c.resourceName);
        const sameLoadedImage = Boolean(prev && cachedCatId && prev.catId === cachedCatId && prev.imageLoaded);
        return {
          ...c,
          catId: cachedCatId,
          imageLoaded: sameLoadedImage,
          imageError: false,
          retries: 0,
          saving: false,
          saved: false,
          error: "",
        };
      });
      this.currentPage = 1;
    },

    async checkAuth() {
      this.checkingAuth = true;
      try {
        const res = await fetch("/api/auth/me", { credentials: "same-origin" });
        if (res.ok) {
          const data = await res.json();
          this.authenticated = Boolean(data.authenticated);
          this.user = data.user;
        } else {
          this.authenticated = false;
          this.user = null;
        }
      } catch {
        this.authenticated = false;
        this.user = null;
      } finally {
        this.checkingAuth = false;
      }
    },

    async logout() {
      this.loggingOut = true;
      try {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin",
        });
      } finally {
        this.clearContactsFromSession();
        this.authenticated = false;
        this.user = null;
        this.contacts = [];
        this.totalContacts = 0;
        this.loggingOut = false;
        this.clearNotice();
      }
    },

    async loadContacts({ forceRefresh = false } = {}) {
      const seq = ++this.contactsLoadSeq;
      this.clearNotice();

      if (!forceRefresh) {
        const cached = this.loadContactsFromSession();
        if (cached) {
          this.hydrateContacts(cached.totalContacts, cached.contacts);
          this.loadingContacts = false;
          await this.assignCatsForCurrentPage();
          return;
        }
      }

      this.loadingContacts = true;
      try {
        const res = await fetch("/api/contacts", { credentials: "same-origin" });
        if (seq !== this.contactsLoadSeq) return;
        if (res.status === 401) {
          this.handleSessionExpired();
          return;
        }
        const data = await res.json();
        if (seq !== this.contactsLoadSeq) return;
        if (!res.ok) {
          throw new Error(data.message || "Could not fetch Google Contacts.");
        }

        this.hydrateContacts(data.totalContacts, data.contacts);
        this.persistContactsToSession();
      } catch (err) {
        if (seq !== this.contactsLoadSeq) return;
        this.showNotice("danger", err instanceof Error ? err.message : "Failed to load contacts.");
        return;
      } finally {
        if (seq === this.contactsLoadSeq) {
          this.loadingContacts = false;
        }
      }

      if (seq !== this.contactsLoadSeq) return;
      // Assign cats after revealing the grid so cards render immediately while images stream in
      await this.assignCatsForCurrentPage();
    },

    async refreshContacts() {
      await this.loadContacts({ forceRefresh: true });
      if (this.authenticated) {
        this.showNotice("success", "Refreshed contacts from Google.");
      }
    },

    async ensureCatPool(minNeeded = PAGE_SIZE * 2) {
      if (this.catPool.length >= minNeeded) return;

      if (this.poolFetchPromise) {
        await this.poolFetchPromise;
        if (this.catPool.length >= minNeeded) return;
      }

      this.loadingPool = true;
      const fetchJob = (async () => {
        try {
          this.poolBucket = (this.poolBucket + 1) % POOL_BUCKET_COUNT;
          const res = await fetch(`/api/cats/pool?limit=100&bucket=${this.poolBucket}`);
          if (!res.ok) {
            throw new Error("Could not fetch cat pool from CATAAS.");
          }
          const data = await res.json();
          const incomingIds = (data.cats || [])
            .map((item) => item.id)
            .filter((id) => typeof id === "string" && id.length > 0 && !this.catPool.includes(id));

          // Prioritize unseen cats first, then allow recycling if the user goes through hundreds
          const unseen = incomingIds.filter((id) => !this.usedCatIds.has(id));
          const fallback = incomingIds.filter((id) => this.usedCatIds.has(id));
          this.catPool.push(...unseen, ...fallback);
          this.persistPoolToSession();
        } catch (err) {
          this.showNotice(
            "warning",
            err instanceof Error ? err.message : "CATAAS is temporarily slow; try again in a moment.",
          );
        } finally {
          this.loadingPool = false;
          this.poolFetchPromise = null;
        }
      })();

      this.poolFetchPromise = fetchJob;
      await fetchJob;
    },

    popNextCatId(excludeIds = new Set()) {
      const idx = this.catPool.findIndex((id) => !excludeIds.has(id));
      if (idx === -1) return "";
      const [catId] = this.catPool.splice(idx, 1);
      this.usedCatIds.add(catId);
      this.persistPoolToSession();
      return catId;
    },

    async assignCatsForContacts(targets) {
      const missing = targets.filter((c) => !c.catId && !c.saved);
      if (missing.length === 0) return false;

      await this.ensureCatPool(missing.length + PAGE_SIZE);
      const usedOnPage = new Set(targets.map((c) => c.catId).filter(Boolean));
      let changed = false;

      for (const contact of missing) {
        const nextId = this.popNextCatId(usedOnPage);
        if (!nextId) break;
        usedOnPage.add(nextId);
        contact.catId = nextId;
        contact.imageLoaded = false;
        contact.imageError = false;
        contact.retries = 0;
        this.assignments[contact.resourceName] = nextId;
        changed = true;
      }

      if (changed) {
        this.persistAssignments();
      }
      return changed;
    },

    async assignCatsForCurrentPage() {
      await this.assignCatsForContacts(this.pageContacts);
      this.scheduleNextPagePrefetch();
    },

    scheduleNextPagePrefetch() {
      if (this.prefetchTimer) {
        clearTimeout(this.prefetchTimer);
        this.prefetchTimer = null;
      }
      if (this.currentPage >= this.totalPages) return;
      this.prefetchTimer = setTimeout(() => {
        this.prefetchTimer = null;
        void this.prefetchNextPage();
      }, PREFETCH_DELAY_MS);
    },

    async prefetchNextPage() {
      if (!this.authenticated || this.currentPage >= this.totalPages) return;
      const nextContacts = this.getContactsForPage(this.currentPage + 1);
      if (nextContacts.length === 0) return;

      await this.assignCatsForContacts(nextContacts);

      for (const contact of nextContacts) {
        if (!contact.catId || contact.saved || this.prefetchedCatIds.has(contact.catId)) continue;
        this.prefetchedCatIds.add(contact.catId);
        const img = new Image();
        img.decoding = "async";
        img.src = this.catImageUrl(contact.catId);
      }
    },

    pruneSavedContacts() {
      const before = this.contacts.length;
      if (before === 0) return 0;
      const remaining = [];
      let pruned = 0;
      for (const contact of this.contacts) {
        if (contact.saved) {
          delete this.assignments[contact.resourceName];
          pruned++;
        } else {
          remaining.push(contact);
        }
      }
      if (pruned > 0) {
        this.contacts = remaining;
        this.persistAssignments();
        this.persistContactsToSession();
      }
      return pruned;
    },

    async onSearchInput(value) {
      const pruned = this.pruneSavedContacts();
      this.searchQuery = value || "";
      this.currentPage = 1;
      if (pruned > 0) {
        this.showNotice("success", `Cleared ${pruned} already-saved contact${pruned === 1 ? "" : "s"} from view.`);
      }
      await this.assignCatsForCurrentPage();
    },

    async changePage(delta) {
      const pruned = this.pruneSavedContacts();
      const next = Math.min(Math.max(1, this.currentPage + delta), this.totalPages);
      this.currentPage = next;
      if (pruned > 0) {
        this.showNotice("success", `Cleared ${pruned} saved contact${pruned === 1 ? "" : "s"} from view.`);
      }
      await this.assignCatsForCurrentPage();
      window.scrollTo({ top: 0, behavior: "smooth" });
    },

    async newCatFor(contact) {
      if (contact.saved || contact.saving || this.bulkSaving) return;
      await this.ensureCatPool(PAGE_SIZE);
      const visibleIds = new Set(this.pageContacts.map((c) => c.catId).filter(Boolean));
      const nextId = this.popNextCatId(visibleIds);
      if (!nextId) {
        this.showNotice("warning", "Could not load a new cat right now. Please try again in a moment.");
        return;
      }
      contact.catId = nextId;
      contact.imageLoaded = false;
      contact.imageError = false;
      contact.error = "";
      this.assignments[contact.resourceName] = nextId;
      this.persistAssignments();
    },

    async handleImageError(contact) {
      if (contact.retries < 2) {
        const failedCatId = contact.catId;
        contact.retries++;
        await this.newCatFor(contact);
        if (contact.catId === failedCatId) {
          contact.imageLoaded = false;
          contact.imageError = true;
        }
      } else {
        contact.imageLoaded = false;
        contact.imageError = true;
      }
    },

    async regenerateAll() {
      if (this.regenCooldown || this.bulkSaving) return;
      const targets = this.pageContacts.filter((c) => !c.saved && !c.saving);
      if (targets.length === 0) return;

      await this.ensureCatPool(targets.length + PAGE_SIZE);
      const currentVisibleIds = new Set(targets.map((c) => c.catId).filter(Boolean));

      for (const contact of targets) {
        const nextId = this.popNextCatId(currentVisibleIds);
        if (!nextId) break;
        currentVisibleIds.add(nextId);
        contact.catId = nextId;
        contact.imageLoaded = false;
        contact.imageError = false;
        contact.retries = 0;
        contact.error = "";
        this.assignments[contact.resourceName] = nextId;
      }

      this.persistAssignments();
      this.regenCooldown = true;
      setTimeout(() => {
        this.regenCooldown = false;
      }, 2000);
    },

    async approveContact(contact) {
      if (contact.saved || contact.saving || !contact.catId) return false;
      contact.saving = true;
      contact.error = "";

      try {
        const res = await fetch("/api/contacts/photo", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            resourceName: contact.resourceName,
            catId: contact.catId,
          }),
        });

        if (res.status === 401) {
          this.handleSessionExpired();
          return false;
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || `Upload failed (${res.status}).`);
        }

        contact.saved = true;
        delete this.assignments[contact.resourceName];
        this.persistAssignments();
        this.persistContactsToSession();
        return true;
      } catch (err) {
        contact.error = err instanceof Error ? err.message : "Failed to save cat photo.";
        return false;
      } finally {
        contact.saving = false;
      }
    },

    openSaveAllDialog() {
      if (this.unsavedOnPageCount === 0 || this.bulkSaving) return;
      if (this.$refs.saveAllDialog) {
        this.$refs.saveAllDialog.open = true;
      }
    },

    closeSaveAllDialog() {
      if (this.$refs.saveAllDialog) {
        this.$refs.saveAllDialog.open = false;
      }
    },

    async confirmSaveAll() {
      this.closeSaveAllDialog();
      const targets = this.pageContacts.filter((c) => !c.saved && !c.saving && c.catId);
      if (targets.length === 0) return;

      this.bulkSaving = true;
      this.bulkTotal = targets.length;
      this.bulkCompleted = 0;
      this.clearNotice();

      let succeeded = 0;
      let failed = 0;
      let cursor = 0;

      const worker = async () => {
        while (cursor < targets.length && this.authenticated) {
          const contact = targets[cursor++];
          const ok = await this.approveContact(contact);
          if (ok) succeeded++;
          else failed++;
          this.bulkCompleted++;
        }
      };

      const workers = Array.from(
        { length: Math.min(SAVE_ALL_CONCURRENCY, targets.length) },
        () => worker(),
      );
      await Promise.all(workers);

      this.bulkSaving = false;

      if (!this.authenticated) return;

      if (failed === 0) {
        this.showNotice(
          "success",
          `Saved ${succeeded} cat photo${succeeded === 1 ? "" : "s"} to Google Contacts! They'll clear automatically when you search or change pages.`,
        );
      } else {
        this.showNotice(
          "warning",
          `Saved ${succeeded} photo${succeeded === 1 ? "" : "s"}, while ${failed} failed (check individual cards to retry).`,
        );
      }
    },

    handleSessionExpired() {
      this.clearContactsFromSession();
      this.authenticated = false;
      this.user = null;
      this.bulkSaving = false;
      this.authErrorMessage =
        "Your Google session expired. Sign in again to continue — your unassigned cat picks are still cached locally.";
    },
  };
};
