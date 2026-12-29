/**
 * How create_order begins an error when nothing was saved. The order form looks for these words:
 * only then is it safe to press Save again, because the order can't be saved twice.
 * It has a file of its own so that the form doesn't have to carry the server's code with it.
 */
export const NOT_SAVED = "The order was not saved";
