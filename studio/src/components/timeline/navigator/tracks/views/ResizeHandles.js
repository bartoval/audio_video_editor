import { show, hide, View } from '../../../../../lib';

/**
 * ResizeHandles - Left and right handles that stretch the clip (ResizeDragStrategy)
 */
export default class ResizeHandles extends View {
  constructor(config, $parent) {
    super($parent);
    this.id = config.id;
    this.$node0 = null;
    this.$node1 = null;
    this.mount();
  }

  render() {
    this.$node0 = document.createElement('div');
    this.$node0.className = 'controller hook-resize hook-resize-right resizable hide-animated';
    this.$node0.setAttribute('data-zone-id', this.id);
    this.$parent.appendChild(this.$node0);

    this.$node1 = document.createElement('div');
    this.$node1.className = 'controller hook-resize hook-resize-left resizable hide-animated';
    this.$node1.setAttribute('data-zone-id', this.id);
    this.$parent.appendChild(this.$node1);
  }

  show() {
    return show([this.$node0, this.$node1]);
  }

  hide() {
    return hide([this.$node0, this.$node1]);
  }
}
