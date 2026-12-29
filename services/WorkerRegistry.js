/**
 * WorkerRegistry — tracks connected remote worker servers.
 * Workers connect via Socket.IO, main server routes jobs to them
 * when local thread slots are full.
 */
class WorkerRegistry {
  constructor() {
    this.workers = new Map(); // workerId -> { socket, maxCapacity, activeJobs, connectedAt, ip }
  }

  // ---------------------------------------------------------------------------
  // Registration
  // ---------------------------------------------------------------------------

  register(socket, workerId, maxCapacity) {
    const existing = this.workers.get(workerId);
    if (existing && existing.socket && existing.socket.id !== socket.id && existing.socket.connected) {
      console.warn(`[WorkerRegistry] ⚠️ Duplicate active workerId rejected: ${workerId}`);
      return { ok: false, alasan: 'duplicate_active_worker_id' };
    }
    this.workers.set(workerId, {
      socket,
      maxCapacity: maxCapacity || 5,
      activeJobs: new Set(),
      activeThreads: 0,
      connectedAt: new Date(),
      ip: socket.handshake?.address || 'unknown'
    });
    console.log(`[WorkerRegistry] ✅ Worker registered: ${workerId} (capacity: ${maxCapacity}, ip: ${socket.handshake?.address})`);
    return { ok: true };
  }

  updateThreads(workerId, activeThreads) {
    const worker = this.workers.get(workerId);
    if (worker) worker.activeThreads = activeThreads;
  }

  unregister(workerId) {
    const worker = this.workers.get(workerId);
    if (worker) {
      console.log(`[WorkerRegistry] ❌ Worker disconnected: ${workerId} (had ${worker.activeJobs.size} active jobs)`);
      this.workers.delete(workerId);
      return worker;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Job dispatch
  // ---------------------------------------------------------------------------

  /** Returns the worker entry with the lowest load that still has capacity, or null */
  getLeastBusy() {
    let best = null;
    let bestLoad = Infinity;
    for (const [id, worker] of this.workers.entries()) {
      // Check if worker has capacity based on active accounts (activeThreads), not file count
      const activeAccounts = worker.activeThreads || 0;
      if (activeAccounts >= worker.maxCapacity) continue;
      const load = activeAccounts / worker.maxCapacity;
      if (load < bestLoad) {
        best = { id, worker };
        bestLoad = load;
      }
    }
    return best;
  }

  hasAvailableWorker() {
    return this.getLeastBusy() !== null;
  }

  /**
   * Dispatch task to the least-busy remote worker.
   * Returns true if dispatched, false if no worker available.
   */
  assignJob(task, preferredWorkerId = null) {
    let target = null;
    if (preferredWorkerId) {
      const preferredWorker = this.workers.get(preferredWorkerId);
      if (preferredWorker) {
        const activeAccounts = preferredWorker.activeThreads || 0;
        if (activeAccounts < preferredWorker.maxCapacity) {
          target = { id: preferredWorkerId, worker: preferredWorker };
        }
      }
    }

    if (!target) {
      target = this.getLeastBusy();
    }

    if (!target) return false;

    const { id, worker } = target;
    worker.activeJobs.add(task.processorId);
    task.assignedWorkerId = id;
    worker.socket.emit('assign-job', {
      processorId: task.processorId,
      emailList:   task.emailList,
      options:     task.options,
      userId:      task.userId,
      username:    task.username,
      fileName:    task.fileName
    });

    console.log(
      `[WorkerRegistry] 📤 Job ${task.processorId} → worker ${id} ` +
      `(load: ${worker.activeJobs.size}/${worker.maxCapacity})`
    );
    return true;
  }

  /** Mark a job as done on the given worker */
  jobComplete(workerId, processorId) {
    const worker = this.workers.get(workerId);
    if (worker) {
      worker.activeJobs.delete(processorId);
      console.log(
        `[WorkerRegistry] ✅ Job ${processorId} done on worker ${workerId} ` +
        `(remaining: ${worker.activeJobs.size})`
      );
    }
  }

  /** Snapshot of all connected workers for SmartDispatcher */
  snapshot() {
    const list = [];
    for (const [id, worker] of this.workers.entries()) {
      list.push({
        nodeId: id,
        online: worker.socket ? worker.socket.connected !== false : false,
        maxThreads: worker.maxCapacity || 5,
        usedSlots: worker.activeThreads || 0,
        reservedSlots: 0,
        standbySlots: 0
      });
    }
    return list;
  }

  /** Dispatch a single chunk to a specific remote worker for SmartDispatcher */
  assignChunk({ workerId, processorId, chunkId, emailList, options, userId, username, fileName, startIndex = 0, totalAccounts = 0 }) {
    const worker = this.workers.get(workerId);
    if (!worker || !worker.socket || worker.socket.connected === false) {
      return false;
    }
    worker.activeJobs.add(processorId);
    worker.socket.emit('assign-job', {
      processorId,
      chunkId,
      emailList,
      options,
      userId,
      username,
      fileName,
      startIndex,
      totalAccounts
    });
    return true;
  }

  /** Send cancel signal to all workers running this job */
  cancelJob(processorId) {
    let matched = 0;
    for (const [id, worker] of this.workers.entries()) {
      if (worker.activeJobs.has(processorId)) {
        worker.socket.emit('cancel-job', { processorId });
        console.log(`[WorkerRegistry] 🚫 Cancel sent to worker ${id} for job ${processorId}`);
        matched++;
      }
    }
    if (matched === 0) {
      // Fallback broadcast in case we lost track
      for (const [, worker] of this.workers.entries()) {
        worker.socket.emit('cancel-job', { processorId });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Status
  // ---------------------------------------------------------------------------

  getStatus() {
    const status = [];
    for (const [id, worker] of this.workers.entries()) {
      const activeThreads = worker.activeThreads || 0;
      const maxCapacity = worker.maxCapacity || 5;
      status.push({
        workerId:      id,
        ip:            worker.ip,
        maxCapacity,
        activeJobs:    worker.activeJobs.size,
        activeThreads,
        freeSlots:     Math.max(0, maxCapacity - activeThreads),
        load:          `${activeThreads}/${maxCapacity}`,
        connectedAt:   worker.connectedAt
      });
    }
    return status;
  }

  get size() {
    return this.workers.size;
  }

  hasWorker(workerId) {
    return this.workers.has(workerId);
  }

  getWorkerJobIds(workerId) {
    const worker = this.workers.get(workerId);
    return worker ? Array.from(worker.activeJobs) : [];
  }

  async requestDisconnect(workerId, reason = 'admin-manual-disconnect', timeoutMs = 5000) {
    const worker = this.workers.get(workerId);
    if (!worker) {
      return { ok: false, workerId, reason: 'not-found', activeJobIds: [] };
    }

    const activeJobIds = Array.from(worker.activeJobs);
    let ack = null;

    try {
      ack = await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error('worker-ack-timeout'));
        }, timeoutMs);

        worker.socket.emit('force-disconnect', { reason, activeJobIds }, (data) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(data || null);
        });
      });
    } catch (err) {
      console.warn(`[WorkerRegistry] force-disconnect ack failed for ${workerId}: ${err.message}`);
    }

    try {
      worker.socket.disconnect(true);
    } catch (err) {
      console.warn(`[WorkerRegistry] socket disconnect failed for ${workerId}: ${err.message}`);
    }

    this.unregister(workerId);

    return {
      ok: true,
      workerId,
      reason,
      activeJobIds,
      ack
    };
  }
}

module.exports = WorkerRegistry;
