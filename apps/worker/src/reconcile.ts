/**
 * Inspects STAGING versions whose lease has expired and either recovers them or marks them FAILED (§5.2).
 * Blobs are not deleted immediately before checking whether they are still referenced (INV-6).
 *
 * TODO(M3): Implement after MetadataStore gains reconcile lookup and transition methods.
 */
export async function reconcileStaging(_env: Env): Promise<void> {}
