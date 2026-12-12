//! Revocable desktop uploads. A reload or close can revoke a pending open,
//! write, or final verification. Disk I/O never holds the registry lock.
use super::*;
use std::sync::{Arc, Mutex};

pub const BLOCK: usize = 1 << 20;

pub struct Queue<S>(Arc<Mutex<Option<Job<S>>>>);

impl<S> Clone for Queue<S> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<S> Default for Queue<S> {
    fn default() -> Self {
        Self(Arc::default())
    }
}

pub struct Reservation<S> {
    queue: Queue<S>,
    owner: String,
    token: String,
}

impl<S> Reservation<S> {
    pub(super) fn start(mut self, stage: Result<S>) -> Result<String> {
        self.queue.restore(&self.owner, &self.token, stage)?;
        Ok(std::mem::take(&mut self.token))
    }
}

impl<S> Drop for Reservation<S> {
    fn drop(&mut self) {
        if !self.token.is_empty() {
            self.queue.cancel(&self.owner, &self.token);
        }
    }
}

struct Job<S> {
    owner: String,
    token: String,
    stage: Option<S>,
}

impl<S> Job<S> {
    fn matches(&self, owner: &str, token: &str) -> bool {
        self.owner == owner && self.token == token
    }
}

impl<S> Queue<S> {
    // Claim the slot before dispatching the blocking task.
    pub fn reserve(&self, owner: &str) -> Result<Reservation<S>> {
        let token = uuid::Uuid::new_v4().to_string();
        let mut slot = self.0.lock().map_err(|_| invalid())?;
        check(slot.is_none())?;
        *slot = Some(Job {
            owner: owner.into(),
            token: token.clone(),
            stage: None,
        });
        Ok(Reservation {
            queue: self.clone(),
            owner: owner.into(),
            token,
        })
    }

    pub(super) fn take(&self, owner: &str, token: &str) -> Result<S> {
        self.0
            .lock()
            .map_err(|_| invalid())?
            .as_mut()
            .filter(|j| j.matches(owner, token))
            .and_then(|j| j.stage.take())
            .ok_or_else(invalid)
    }

    pub(super) fn restore(&self, owner: &str, token: &str, result: Result<S>) -> Result<()> {
        let mut slot = self.0.lock().map_err(|_| invalid())?;
        let job = slot
            .as_mut()
            .filter(|j| j.matches(owner, token))
            .ok_or(ErrorKind::Interrupted)?;
        match result {
            Ok(stage) => job.stage = Some(stage),
            Err(error) => {
                *slot = None;
                return Err(error);
            }
        }
        Ok(())
    }

    pub(super) fn update(
        &self,
        owner: &str,
        token: &str,
        write: impl FnOnce(&mut S) -> Result<()>,
    ) -> Result<()> {
        let mut stage = self.take(owner, token)?;
        let result = write(&mut stage);
        self.restore(owner, token, result.map(|()| stage))
    }

    pub(super) fn finish(
        &self,
        owner: &str,
        token: &str,
        verify: impl FnOnce(&S, &dyn Fn() -> bool) -> Result<()>,
        publish: impl FnOnce(S) -> Result<()>,
    ) -> Result<()> {
        let stage = self.take(owner, token)?;
        let verified = verify(&stage, &|| {
            !self
                .0
                .lock()
                .is_ok_and(|slot| slot.as_ref().is_some_and(|j| j.matches(owner, token)))
        });
        // Claim publication only if this upload still owns the slot. Once
        // claimed, the atomic no-replace rename can no longer be cancelled.
        self.0
            .lock()
            .map_err(|_| invalid())?
            .take_if(|j| j.matches(owner, token))
            .ok_or(ErrorKind::Interrupted)?;
        verified?;
        publish(stage)
    }

    pub fn cancel(&self, owner: &str, token: &str) {
        let _ = self
            .0
            .lock()
            .unwrap()
            .take_if(|job| job.matches(owner, token));
    }

    pub fn close_owner(&self, owner: &str) {
        let _ = self.0.lock().unwrap().take_if(|job| job.owner == owner);
    }

    pub fn shutdown(&self) {
        let _ = self.0.lock().unwrap().take();
    }
}
