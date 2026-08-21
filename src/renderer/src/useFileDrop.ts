import { useEffect, useState } from 'react'

/**
 * Files dropped anywhere on the window.
 *
 * Window-wide rather than a target you must hit: the conversation fades when
 * attention is elsewhere, so aiming at it would mean dragging toward something
 * half-invisible. Dropping anywhere means the same thing.
 *
 * The default handler must be prevented on *both* dragover and drop, or the
 * browser navigates the window to the dropped file — which in a desktop shell
 * means the app is simply replaced by a text file.
 */
export function useFileDrop(onFiles: (files: File[]) => void): { dragging: boolean } {
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    // dragenter/dragleave fire per element crossed, so a plain boolean flickers
    // as the pointer moves over children. Counting depth does not.
    let depth = 0

    const carriesFiles = (event: DragEvent): boolean =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')

    const onDragEnter = (event: DragEvent): void => {
      if (!carriesFiles(event)) return
      depth += 1
      setDragging(true)
    }
    const onDragOver = (event: DragEvent): void => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (): void => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const onDrop = (event: DragEvent): void => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (files.length > 0) onFiles(files)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)

    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [onFiles])

  return { dragging }
}
